/**
 * Posts queued events in groups, one link at a time and in order.
 *
 * @author Braydon (Rainnny)
 */
import type { LinkRepository } from "../storage/linkRepository.js";
import type { QueuedRow, QueueRepository } from "../storage/queueRepository.js";
import type { DeliveryResult, EventPublisher } from "./types.js";

const MAXIMUM_GROUP_SIZE = 10;
// A card that never goes quiet is still posted after this many windows.
const MAXIMUM_WAIT_WINDOWS = 6;
const FIRST_RETRY_DELAY_MS = 5_000;
const MAXIMUM_RETRY_DELAY_MS = 5 * 60_000;

interface DelivererOptions {
	links: LinkRepository;
	queue: QueueRepository;
	publish: EventPublisher;
	groupWindowMs: number;
}

/** Delivers the queue. Links are independent, so one slow or failing channel never holds up another. */
export class Deliverer {
	readonly #options: DelivererOptions;
	readonly #busyLinks = new Set<number>();
	// Held in memory only: after a restart it is worth trying straight away.
	readonly #retries = new Map<number, { attempts: number; retryAt: number; rowIds: number[] }>();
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
		const queued = Map.groupBy(this.#options.queue.listRows(), (row) => row.linkId);
		const now = Date.now();
		const started: Promise<void>[] = [];
		for (const [linkId, rows] of queued) {
			const retryAt = this.#retries.get(linkId)?.retryAt ?? 0;
			if (!this.#busyLinks.has(linkId) && retryAt <= now && this.#nextGroup(linkId, rows)) {
				started.push(this.#deliverLink(linkId));
			}
		}
		return started;
	}

	// Only the group holding the oldest event may go, which keeps a link's posts in order.
	#nextGroup(linkId: number, rows: QueuedRow[]): number[] | null {
		// A retry must hold exactly what was tried before, or Discord cannot recognise it as a repeat.
		const attemptedIds = this.#retries.get(linkId)?.rowIds ?? [];
		const attempted = rows.filter((row) => attemptedIds.includes(row.id));
		if (attempted.length > 0) {
			return attempted.map((row) => row.id);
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
		return quiet || overdue ? group.slice(0, MAXIMUM_GROUP_SIZE).map((row) => row.id) : null;
	}

	async #deliverLink(linkId: number): Promise<void> {
		const { links, queue } = this.#options;
		this.#busyLinks.add(linkId);
		try {
			while (!this.#stopped) {
				// Looked up each round, because the link may be paused or removed while a post is in flight.
				const link = links.listActive().find((candidate) => candidate.id === linkId);
				const rowIds =
					link &&
					this.#nextGroup(
						linkId,
						queue.listRows().filter((row) => row.linkId === linkId),
					);
				if (!link || !rowIds) {
					return;
				}
				const { startsAt: _startsAt, ...publicLink } = link;
				const result = await this.#publish(publicLink, queue.getEvents(rowIds));
				if (result === "sent") {
					queue.delete(rowIds);
					this.#retries.delete(linkId);
				} else if (result === "gone") {
					console.warn(`[sync] Channel ${link.channelId} is gone, removing link ${linkId}`);
					links.remove(link.guildId, linkId);
					this.#retries.delete(linkId);
				} else {
					const attempts = (this.#retries.get(linkId)?.attempts ?? 0) + 1;
					const delayMs = Math.min(
						FIRST_RETRY_DELAY_MS * 2 ** (attempts - 1),
						MAXIMUM_RETRY_DELAY_MS,
					);
					this.#retries.set(linkId, { attempts, retryAt: Date.now() + delayMs, rowIds });
					return;
				}
			}
		} catch (error) {
			console.error(`[sync] Delivery for link ${linkId} failed:`, error);
		} finally {
			this.#busyLinks.delete(linkId);
		}
	}

	async #publish(...[link, events]: Parameters<EventPublisher>): Promise<DeliveryResult> {
		try {
			return await this.#options.publish(link, events);
		} catch (error) {
			console.error(`[sync] Publishing to channel ${link.channelId} threw:`, error);
			return "retry";
		}
	}
}
