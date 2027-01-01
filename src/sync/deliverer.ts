/**
 * Posts queued events in groups, one link at a time and in order.
 *
 * @author Braydon (Rainnny)
 */
import type { DatabaseSync } from "node:sqlite";
import type { HealthRepository } from "../storage/healthRepository.js";
import type { LinkRepository } from "../storage/linkRepository.js";
import type { QueuedRow, QueueRepository } from "../storage/queueRepository.js";
import type { BoardLink } from "../storage/types.js";
import { trimBacklog } from "./backlog.js";
import type { DeliveryOutcome, EventPublisher } from "./types.js";

const MAXIMUM_GROUP_SIZE = 10;
// A card that never goes quiet is still posted after this many windows.
const MAXIMUM_WAIT_WINDOWS = 6;
const FIRST_RETRY_DELAY_MS = 5_000;
const MAXIMUM_RETRY_DELAY_MS = 5 * 60_000;

interface DelivererOptions {
	database: DatabaseSync;
	health: HealthRepository;
	links: LinkRepository;
	queue: QueueRepository;
	publish: EventPublisher;
	groupWindowMs: number;
}

/** What to try again and when. Only holds for the channel it was tried in. */
interface RetryState {
	channelId: string;
	attempts: number;
	retryAt: number;
	groupKey: string;
	rowIds: number[];
}

/** Delivers the queue. Links are independent, so one slow or failing channel never holds up another. */
export class Deliverer {
	readonly #options: DelivererOptions;
	readonly #busyLinks = new Set<number>();
	// Held in memory only: after a restart it is worth trying straight away.
	readonly #retries = new Map<number, RetryState>();
	#stopped = false;

	constructor(options: DelivererOptions) {
		this.#options = options;
	}

	start(): void {
		this.#stopped = false;
	}

	/** Stops further groups from being started. */
	stop(): void {
		this.#stopped = true;
	}

	/** Starts posting for every link with a group ready and returns that work so shutdown can wait for it. */
	startDueDeliveries(): Promise<void>[] {
		const { links, queue, database } = this.#options;
		const queued = Map.groupBy(queue.listRows(), (row) => row.linkId);
		if (queued.size === 0) {
			return [];
		}
		const activeLinks = new Map(links.listActive().map((link) => [link.id, link]));
		const now = Date.now();
		const started: Promise<void>[] = [];
		for (const [linkId, queuedRows] of queued) {
			const link = activeLinks.get(linkId);
			if (!link || this.#busyLinks.has(linkId)) {
				continue;
			}
			// Also while waiting to retry, as that is when a backlog builds up.
			const rows = trimBacklog(database, queue, link, queuedRows);
			if ((this.#getRetry(link)?.retryAt ?? 0) <= now && this.#nextGroup(link, rows)) {
				started.push(this.#deliverLink(linkId));
			}
		}
		return started;
	}

	#getRetry(link: BoardLink): RetryState | null {
		const retry = this.#retries.get(link.id);
		return retry?.channelId === link.channelId ? retry : null;
	}

	// Only the group holding the oldest event may go, which keeps a link's posts in order.
	#nextGroup(link: BoardLink, rows: QueuedRow[]): QueuedRow[] | null {
		// A retry must hold exactly what was tried before, or Discord cannot recognise it as a repeat.
		const retry = this.#getRetry(link);
		// The group is compared too, because a skipped notice takes over the id of a row it replaces.
		const attempted = rows.filter(
			(row) => row.groupKey === retry?.groupKey && retry.rowIds.includes(row.id),
		);
		if (attempted.length > 0) {
			return attempted;
		}
		const oldest = rows[0];
		if (!oldest) {
			return null;
		}
		const group = rows.filter((row) => row.groupKey === oldest.groupKey);
		const newestQueuedAt = Math.max(...group.map((row) => row.queuedAt));
		const now = Date.now();
		const { groupWindowMs } = this.#options;
		const quiet = now - newestQueuedAt >= groupWindowMs;
		const overdue = now - oldest.queuedAt >= groupWindowMs * MAXIMUM_WAIT_WINDOWS;
		return quiet || overdue ? group.slice(0, MAXIMUM_GROUP_SIZE) : null;
	}

	async #deliverLink(linkId: number): Promise<void> {
		const { links, queue, database, health } = this.#options;
		const findLink = () => links.listActive().find((candidate) => candidate.id === linkId);
		this.#busyLinks.add(linkId);
		try {
			while (!this.#stopped) {
				// Looked up each round, because the link may be paused or removed while a post is in flight.
				const link = findLink();
				const group =
					link && this.#nextGroup(link, trimBacklog(database, queue, link, queue.listRows(linkId)));
				if (!link || !group) {
					return;
				}
				const rowIds = group.map((row) => row.id);
				const { startsAt: _startsAt, ...publicLink } = link;
				const { result, failure } = await this.#publish(publicLink, queue.getEvents(rowIds));
				if (result === "sent") {
					queue.delete(rowIds);
				}
				// The link may have been paused, removed or moved, which makes any problem out of date.
				if (findLink()?.channelId !== link.channelId) {
					continue;
				}
				if (result === "sent") {
					this.#retries.delete(linkId);
					health.clearDeliveryProblem(linkId);
				} else if (result === "gone") {
					console.warn(`[sync] Channel ${link.channelId} is gone, removing link ${linkId}`);
					links.remove(link.guildId, linkId);
					this.#retries.delete(linkId);
				} else {
					this.#scheduleRetry(link, group);
					health.recordDeliveryProblem(linkId, failure ?? "Posting failed", Date.now());
					return;
				}
			}
		} catch (error) {
			console.error(`[sync] Delivery for link ${linkId} failed:`, error);
		} finally {
			this.#busyLinks.delete(linkId);
		}
	}

	#scheduleRetry(link: BoardLink, group: QueuedRow[]): void {
		const attempts = (this.#getRetry(link)?.attempts ?? 0) + 1;
		const delayMs = Math.min(FIRST_RETRY_DELAY_MS * 2 ** (attempts - 1), MAXIMUM_RETRY_DELAY_MS);
		this.#retries.set(link.id, {
			channelId: link.channelId,
			attempts,
			retryAt: Date.now() + delayMs,
			groupKey: group[0]?.groupKey ?? "",
			rowIds: group.map((row) => row.id),
		});
	}

	async #publish(...[link, events]: Parameters<EventPublisher>): Promise<DeliveryOutcome> {
		try {
			return await this.#options.publish(link, events);
		} catch (error) {
			console.error(`[sync] Publishing to channel ${link.channelId} threw:`, error);
			return { result: "retry", failure: "Something went wrong in the bot while posting" };
		}
	}
}
