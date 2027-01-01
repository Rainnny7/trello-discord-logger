/**
 * Reads each linked board's new actions and queues them for the links that want them.
 *
 * @author Braydon (Rainnny)
 */
import type { DatabaseSync } from "node:sqlite";
import { runInTransaction } from "../storage/database.js";
import type { HealthRepository } from "../storage/healthRepository.js";
import type { ActiveBoardLink, LinkRepository } from "../storage/linkRepository.js";
import type { QueueRepository } from "../storage/queueRepository.js";
import type { SnapshotRepository } from "../storage/snapshotRepository.js";
import { mapAction } from "../trello/actionMapper.js";
import type { TrelloAction } from "../trello/actionTypes.js";
import type { TrelloCardPlacement, TrelloClient } from "../trello/trelloClient.js";
import type { BoardEvent } from "../trello/types.js";
import { MAXIMUM_BACKLOG_AGE_MS, recordSkipped } from "./backlog.js";
import { type CardChanges, CardSnapshotWatcher } from "./cardSnapshot.js";
import { matchesFilters } from "./filters.js";
import { describeReadProblem } from "./readProblem.js";

// Low enough that a burst of polls stays well under Trello's 100 requests per 10 seconds.
const MAXIMUM_CONCURRENT_POLLS = 4;
const MAXIMUM_FAILURE_DELAY_MS = 5 * 60_000;
const ACCESS_FAILURE_DELAY_MS = 10 * 60_000;
const FAILURE_REMINDER_MS = 60 * 60_000;

// Deleted and departed cards can only be matched to a label filter by the labels they had before.
function needsHiddenCardLabels(link: ActiveBoardLink): boolean {
	return (
		link.labelIds.length > 0 && (link.categories.includes("cards") || link.categories.includes("moves"))
	);
}

function wantsSnapshot(link: ActiveBoardLink): boolean {
	return (
		link.categories.includes("labels") ||
		link.categories.includes("checklists") ||
		needsHiddenCardLabels(link)
	);
}

/** When a cursor points to. The first 8 digits of a Trello id are its creation time. */
function cursorTime(since: string): number {
	return since.includes("T") ? Date.parse(since) : Number.parseInt(since.slice(0, 8), 16) * 1000;
}

/** Changes left out because they happened too long before the first check after an outage. */
interface Gap {
	/** ISO date from which changes are posted again. */
	endsAt: string;
	events: BoardEvent[];
	/** The raw changes, which can still hold a new name for the board. */
	actions: TrelloAction[];
	/** False if there were more than could be looked at. */
	isComplete: boolean;
}

function recordGap(
	queue: QueueRepository,
	link: ActiveBoardLink,
	events: BoardEvent[],
	isComplete: boolean,
): void {
	const count = events.filter((event) => link.categories.includes(event.category)).length;
	if (count > 0 || !isComplete) {
		// Where the cards were and which labels they had is no longer known, so filtered links get no number.
		const isExact = isComplete && link.listIds.length === 0 && link.labelIds.length === 0;
		recordSkipped(queue, link, isExact ? count : null);
	}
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
	health: HealthRepository;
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
	#stopped = false;

	constructor(options: BoardPollerOptions) {
		this.#options = options;
		this.#watcher = new CardSnapshotWatcher(options.trello, options.snapshots);
	}

	start(): void {
		this.#stopped = false;
	}

	/** Stops failures from being recorded, because shutting down cancels running Trello requests. */
	stop(): void {
		this.#stopped = true;
	}

	/** Starts the polls that are due and returns them so shutdown can wait for them. */
	startDuePolls(): Promise<void>[] {
		this.#options.queue.deleteUnusedCursors();
		this.#options.snapshots.deleteUnused();
		this.#options.health.deleteUnused();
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
			await this.#readBoard(boardId, startedAt);
			if (schedule.failures > 0) {
				console.log(`[sync] Board ${boardId} can be read again`);
			}
			schedule.failures = 0;
			schedule.lastStatus = null;
			schedule.nextPollAt = startedAt + this.#options.pollIntervalMs;
		} catch (error) {
			if (!this.#stopped) {
				this.#recordFailure(boardId, schedule, error);
			}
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
		const problem = describeReadProblem(error);

		if (
			schedule.failures === 0 ||
			status !== schedule.lastStatus ||
			now - schedule.lastLoggedAt >= FAILURE_REMINDER_MS
		) {
			const reason = error instanceof Error ? error.message : String(error);
			console.error(`[sync] Cannot read board ${boardId}, will keep retrying: ${problem} [${reason}]`);
			schedule.lastLoggedAt = now;
		}
		schedule.failures++;
		schedule.lastStatus = status;
		try {
			this.#options.health.recordReadProblem(boardId, problem, now);
		} catch (databaseError) {
			// The board's failure may itself be a database problem, which must not stop the bot.
			console.error(`[sync] Cannot store the problem with board ${boardId}:`, databaseError);
		}
	}

	async #readBoard(boardId: string, startedAt: number): Promise<void> {
		const { database, links, queue, health, trello } = this.#options;
		const linksOnBoard = () => links.listActive().filter((link) => link.boardId === boardId);
		const initialLinks = linksOnBoard();
		if (initialLinks.length === 0) {
			return;
		}
		// Link start times use this machine's clock; action dates use Trello's.
		const startTime = (link: ActiveBoardLink) => link.startsAt + trello.clockOffsetMs;
		const cursor =
			queue.getCursor(boardId) ?? new Date(Math.min(...initialLinks.map(startTime))).toISOString();
		const gap = await this.#readGap(boardId, cursor, startedAt);
		const since = gap?.endsAt ?? cursor;
		const actions = await trello.getActions(boardId, since);
		const events = actions.flatMap(mapAction);

		const { changes, problem } = await this.#readChanges(boardId, linksOnBoard());

		const needsPlacement =
			events.some((event) => event.card !== null) &&
			linksOnBoard().some((link) => link.listIds.length > 0 || link.labelIds.length > 0);
		const departedCardIds = new Set(
			actions
				.filter(({ type }) => type === "deleteCard" || type === "moveCardFromBoard")
				.map((action) => action.data.card?.id),
		);
		if (needsPlacement) {
			await this.#addPlacements(boardId, events, changes?.cards ?? [], departedCardIds);
		}

		await this.#addLists(boardId, [...events, ...(changes?.events ?? [])], changes?.cards ?? []);

		runInTransaction(database, () => {
			const now = Date.now();
			const renamedTo = [...(gap?.actions ?? []), ...actions].findLast(
				(action) => action.type === "updateBoard" && action.data.old?.name !== undefined,
			)?.data.board?.name;
			if (renamedTo) {
				links.renameBoard(boardId, renamedTo);
			}
			// Read again: links may have been paused, removed or added while Trello was answering.
			for (const link of linksOnBoard()) {
				const isSince = (event: BoardEvent) => Date.parse(event.occurredAt) >= startTime(link);
				if (gap && startTime(link) < Date.parse(gap.endsAt)) {
					recordGap(queue, link, gap.events.filter(isSince), gap.isComplete);
				}
				const wanted = events.filter((event) => isSince(event) && matchesFilters(link, event));
				const wantedChanges =
					changes && link.startsAt <= changes.baselineAt
						? changes.events.filter((event) => matchesFilters(link, event))
						: [];
				// How old each of these is cannot be told, so after a long outage they are all skipped.
				if (changes && changes.readAt - changes.baselineAt > MAXIMUM_BACKLOG_AGE_MS) {
					if (wantedChanges.length > 0) {
						recordSkipped(queue, link, wantedChanges.length);
					}
				} else {
					wanted.push(...wantedChanges);
				}
				for (const event of wanted) {
					queue.enqueue(link.id, event.card?.id ?? "", event, now);
				}
			}
			queue.setCursor(boardId, actions.at(-1)?.id ?? since);
			health.recordCheck(boardId, startedAt, problem);
			// Checked again so a snapshot is not brought back after its last interested link has gone.
			if (changes && linksOnBoard().some(wantsSnapshot)) {
				for (const cardId of departedCardIds) {
					if (cardId && changes.snapshot.hiddenCardLabels) {
						delete changes.snapshot.hiddenCardLabels[cardId];
					}
				}
				this.#watcher.save(boardId, changes);
			}
		});
	}

	/**
	 * After a long time without a successful check, looks at the changes that are too old to post, so that
	 * links are only told about skipped changes if there were any. Returns null if there is no such gap.
	 */
	async #readGap(boardId: string, cursor: string, startedAt: number): Promise<Gap | null> {
		const { health, trello } = this.#options;
		// A quiet board has an old cursor too, so the last check decides where there has been one.
		const lastReadAt = health.getCheckedAt(boardId) ?? cursorTime(cursor);
		if (startedAt - lastReadAt <= MAXIMUM_BACKLOG_AGE_MS) {
			return null;
		}
		const endsAt = new Date(startedAt + trello.clockOffsetMs - MAXIMUM_BACKLOG_AGE_MS).toISOString();
		const { actions, isComplete } = await trello.getActionsBetween(boardId, cursor, endsAt);
		return { endsAt, events: actions.flatMap(mapAction), actions, isComplete };
	}

	// A failure here must not hold back the actions; the stored snapshot stays, so nothing is missed.
	async #readChanges(
		boardId: string,
		links: ActiveBoardLink[],
	): Promise<{ changes: CardChanges | null; problem: string | null }> {
		if (!links.some(wantsSnapshot)) {
			return { changes: null, problem: null };
		}
		try {
			const changes = await this.#watcher.read(boardId, links[0]?.boardName ?? "", {
				boardLabels: links.some((link) => link.categories.includes("labels")),
				hiddenCardLabels: links.some(needsHiddenCardLabels),
			});
			this.#failingSnapshots.delete(boardId);
			return { changes, problem: null };
		} catch (error) {
			// Shutting down cancels the request, which is not a problem with the board.
			if (this.#stopped) {
				throw error;
			}
			if (!this.#failingSnapshots.has(boardId)) {
				const reason = error instanceof Error ? error.message : String(error);
				console.error(`[sync] Cannot check labels and check items on board ${boardId}: ${reason}`);
				this.#failingSnapshots.add(boardId);
			}
			return {
				changes: null,
				problem: `Labels and checklist items could not be checked: ${describeReadProblem(error)}`,
			};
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
	// and those moved to another board are in neither, so the labels they were last seen with are used.
	async #addPlacements(
		boardId: string,
		events: BoardEvent[],
		visible: TrelloCardPlacement[],
		departedCardIds: Set<string | undefined>,
	): Promise<void> {
		let cards = new Map(visible.map((card) => [card.id, card]));
		if (events.some(({ card }) => card && !cards.has(card.id) && !departedCardIds.has(card.id))) {
			cards = new Map((await this.#options.trello.getCards(boardId)).map((card) => [card.id, card]));
		}
		const stored = departedCardIds.size > 0 ? this.#options.snapshots.get(boardId)?.snapshot : null;
		for (const event of events) {
			if (!event.card) {
				continue;
			}
			const { id } = event.card;
			const card = cards.get(id);
			const labelIds =
				card?.idLabels ?? stored?.cards[id]?.labelIds ?? stored?.hiddenCardLabels?.[id] ?? [];
			event.listIds = [...new Set([...event.listIds, ...(card ? [card.idList] : [])])];
			event.labelIds = [...new Set([...event.labelIds, ...labelIds])];
		}
	}
}
