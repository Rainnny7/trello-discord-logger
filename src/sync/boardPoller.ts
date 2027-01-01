/**
 * Reads each linked board's new actions and queues them for the links that want them.
 *
 * @author Braydon (Rainnny)
 */
import type { DatabaseSync } from "node:sqlite";
import { runInTransaction } from "../storage/database.js";
import type { ActiveBoardLink, LinkRepository } from "../storage/linkRepository.js";
import type { QueueRepository } from "../storage/queueRepository.js";
import type { SnapshotRepository } from "../storage/snapshotRepository.js";
import { mapAction } from "../trello/actionMapper.js";
import type { TrelloCardPlacement, TrelloClient } from "../trello/trelloClient.js";
import type { BoardEvent } from "../trello/types.js";
import { type CardChanges, CardSnapshotWatcher } from "./cardSnapshot.js";
import { matchesFilters } from "./filters.js";

// Low enough that a burst of polls stays well under Trello's 100 requests per 10 seconds.
const MAXIMUM_CONCURRENT_POLLS = 4;
const MAXIMUM_FAILURE_DELAY_MS = 5 * 60_000;
const ACCESS_FAILURE_DELAY_MS = 10 * 60_000;
const FAILURE_REMINDER_MS = 60 * 60_000;

function wantsSnapshot(link: ActiveBoardLink): boolean {
	return link.categories.includes("labels") || link.categories.includes("checklists");
}

interface BoardSchedule {
	nextPollAt: number;
	polling: boolean;
	failures: number;
	lastStatus: number | null;
	lastLoggedAt: number;
}

interface BoardPollerOptions {
	database: DatabaseSync;
	links: LinkRepository;
	queue: QueueRepository;
	snapshots: SnapshotRepository;
	trello: TrelloClient;
	pollIntervalMs: number;
}

/** Polls every board that has an unpaused link, once per interval. */
export class BoardPoller {
	readonly #options: BoardPollerOptions;
	readonly #schedules = new Map<string, BoardSchedule>();
	readonly #watcher: CardSnapshotWatcher;
	readonly #failingSnapshots = new Set<string>();
	#activePolls = 0;

	constructor(options: BoardPollerOptions) {
		this.#options = options;
		this.#watcher = new CardSnapshotWatcher(options.trello, options.snapshots);
	}

	/** Starts the polls that are due and returns them so shutdown can wait for them. */
	startDuePolls(): Promise<void>[] {
		this.#options.queue.deleteUnusedCursors();
		this.#options.snapshots.deleteUnused();
		const boardIds = new Set(this.#options.links.listActive().map((link) => link.boardId));
		for (const [boardId, schedule] of this.#schedules) {
			if (!boardIds.has(boardId) && !schedule.polling) {
				this.#schedules.delete(boardId);
			}
		}
		for (const boardId of boardIds) {
			if (!this.#schedules.has(boardId)) {
				this.#schedules.set(boardId, {
					nextPollAt: 0,
					polling: false,
					failures: 0,
					lastStatus: null,
					lastLoggedAt: 0,
				});
			}
		}

		const now = Date.now();
		// Longest overdue first, so the concurrency limit cannot starve any board.
		const due = [...this.#schedules]
			.filter(([, schedule]) => !schedule.polling && schedule.nextPollAt <= now)
			.sort(([, first], [, second]) => first.nextPollAt - second.nextPollAt)
			.slice(0, MAXIMUM_CONCURRENT_POLLS - this.#activePolls);
		return due.map(([boardId, schedule]) => this.#poll(boardId, schedule));
	}

	async #poll(boardId: string, schedule: BoardSchedule): Promise<void> {
		const startedAt = Date.now();
		schedule.polling = true;
		this.#activePolls++;
		try {
			await this.#readBoard(boardId);
			if (schedule.failures > 0) {
				console.log(`[sync] Board ${boardId} can be read again`);
			}
			schedule.failures = 0;
			schedule.lastStatus = null;
			schedule.nextPollAt = startedAt + this.#options.pollIntervalMs;
		} catch (error) {
			this.#recordFailure(boardId, schedule, error);
		} finally {
			schedule.polling = false;
			this.#activePolls--;
		}
	}

	#recordFailure(boardId: string, schedule: BoardSchedule, error: unknown): void {
		const status = (error as { status?: number }).status ?? null;
		const now = Date.now();
		const accessDenied = status === 401 || status === 404;
		const delayMs = accessDenied
			? ACCESS_FAILURE_DELAY_MS
			: Math.min(this.#options.pollIntervalMs * 2 ** schedule.failures, MAXIMUM_FAILURE_DELAY_MS);
		schedule.nextPollAt = now + Math.max(delayMs, this.#options.pollIntervalMs);

		if (
			schedule.failures === 0 ||
			status !== schedule.lastStatus ||
			now - schedule.lastLoggedAt >= FAILURE_REMINDER_MS
		) {
			let explanation = error instanceof Error ? error.message : String(error);
			if (status === 401) {
				explanation =
					"Trello rejected the token (401). It may be revoked, or lack access to this board.";
			} else if (status === 404) {
				explanation =
					"The board was not found (404). It may be deleted or no longer shared with this account.";
			}
			console.error(`[sync] Cannot read board ${boardId}, will keep retrying: ${explanation}`);
			schedule.lastLoggedAt = now;
		}
		schedule.failures++;
		schedule.lastStatus = status;
	}

	async #readBoard(boardId: string): Promise<void> {
		const { database, links, queue, trello } = this.#options;
		const linksOnBoard = () => links.listActive().filter((link) => link.boardId === boardId);
		const initialLinks = linksOnBoard();
		if (initialLinks.length === 0) {
			return;
		}
		// Link start times use this machine's clock; action dates use Trello's.
		const startTime = (link: ActiveBoardLink) => link.startsAt + trello.clockOffsetMs;
		const since =
			queue.getCursor(boardId) ?? new Date(Math.min(...initialLinks.map(startTime))).toISOString();
		const actions = await trello.getActions(boardId, since);
		const events = actions.map(mapAction).filter((event) => event !== null);

		const changes = linksOnBoard().some(wantsSnapshot)
			? await this.#readChanges(boardId, initialLinks[0]?.boardName ?? "")
			: null;

		const needsPlacement =
			events.some((event) => event.card !== null) &&
			linksOnBoard().some((link) => link.listIds.length > 0 || link.labelIds.length > 0);
		if (needsPlacement) {
			await this.#addPlacements(boardId, events, changes?.cards ?? []);
		}

		await this.#addLists(boardId, [...events, ...(changes?.events ?? [])], changes?.cards ?? []);

		runInTransaction(database, () => {
			const now = Date.now();
			const enqueue = (link: ActiveBoardLink, event: BoardEvent) => {
				if (matchesFilters(link, event)) {
					queue.enqueue(link.id, event.card?.id ?? "", event, now);
				}
			};
			const renamedTo = actions.findLast(
				(action) => action.type === "updateBoard" && action.data.old?.name !== undefined,
			)?.data.board?.name;
			if (renamedTo) {
				links.renameBoard(boardId, renamedTo);
			}
			// Read again: links may have been paused, removed or added while Trello was answering.
			for (const link of linksOnBoard()) {
				for (const event of events) {
					if (Date.parse(event.occurredAt) >= startTime(link)) {
						enqueue(link, event);
					}
				}
				if (changes && link.startsAt <= changes.baselineAt) {
					for (const event of changes.events) {
						enqueue(link, event);
					}
				}
			}
			queue.setCursor(boardId, actions.at(-1)?.id ?? since);
			// Checked again so a snapshot is not brought back after its last interested link has gone.
			if (changes && linksOnBoard().some(wantsSnapshot)) {
				this.#watcher.save(boardId, changes);
			}
		});
	}

	// A failure here must not hold back the actions; the stored snapshot stays, so nothing is missed.
	async #readChanges(boardId: string, boardName: string): Promise<CardChanges | null> {
		try {
			const changes = await this.#watcher.read(boardId, boardName);
			this.#failingSnapshots.delete(boardId);
			return changes;
		} catch (error) {
			if (!this.#failingSnapshots.has(boardId)) {
				const reason = error instanceof Error ? error.message : String(error);
				console.error(`[sync] Cannot check labels and check items on board ${boardId}: ${reason}`);
				this.#failingSnapshots.add(boardId);
			}
			return null;
		}
	}

	// Most actions do not name the card's list. It is only for show, so events go without it if Trello fails.
	async #addLists(boardId: string, events: BoardEvent[], visible: TrelloCardPlacement[]): Promise<void> {
		const listIds = new Map(visible.map((card) => [card.id, card.idList]));
		const incomplete = events.filter((event) => !event.list && event.card && listIds.has(event.card.id));
		if (incomplete.length === 0) {
			return;
		}
		const lists = await this.#options.trello.getLists(boardId).catch(() => []);
		for (const event of incomplete) {
			const listId = event.card && listIds.get(event.card.id);
			event.list = lists.find((list) => list.id === listId) ?? null;
		}
	}

	// Archived cards are not in the snapshot, so all cards are fetched only when one is needed. Deleted cards
	// are missing from both, so their events keep only what the action itself said.
	async #addPlacements(
		boardId: string,
		events: BoardEvent[],
		visible: TrelloCardPlacement[],
	): Promise<void> {
		let cards = new Map(visible.map((card) => [card.id, card]));
		if (events.some((event) => event.card && !cards.has(event.card.id))) {
			cards = new Map((await this.#options.trello.getCards(boardId)).map((card) => [card.id, card]));
		}
		for (const event of events) {
			const card = event.card && cards.get(event.card.id);
			if (card) {
				event.listIds = [...new Set([...event.listIds, card.idList])];
				event.labelIds = [...new Set([...event.labelIds, ...card.idLabels])];
			}
		}
	}
}
