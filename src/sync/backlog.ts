/**
 * Limits how many changes can pile up, replacing what is left out with a single notice.
 *
 * @author Braydon (Rainnny)
 */
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { runInTransaction } from "../storage/database.js";
import { type QueuedRow, type QueueRepository, SKIPPED_GROUP_KEY } from "../storage/queueRepository.js";
import type { BoardLink } from "../storage/types.js";
import type { BoardEvent } from "../trello/types.js";

/** Most changes that may wait to be posted per link. Posting more would bury the channel. */
export const MAXIMUM_QUEUED_EVENTS = 100;

/** Older changes are no longer news. Limits both waiting in the queue and catching up after an outage. */
export const MAXIMUM_BACKLOG_AGE_MS = 24 * 60 * 60_000;

function createNotice(link: BoardLink, count: number | null): BoardEvent {
	const subject = count === null ? "older changes" : `${count} older change${count === 1 ? "" : "s"}`;
	return {
		id: `skipped-${randomUUID()}`,
		category: "board",
		kind: "skipped",
		board: { id: link.boardId, name: link.boardName, url: `https://trello.com/b/${link.boardId}` },
		card: null,
		list: null,
		actor: null,
		summary: `${subject} skipped`,
		items: [],
		detail: null,
		occurredAt: new Date().toISOString(),
		listIds: [],
		labelIds: [],
	};
}

/**
 * Queues a notice that changes were left out, or adds to the one already waiting. The count is null if it is
 * not known. Pass the row id of a deleted event to put the notice in its place.
 */
export function recordSkipped(
	queue: QueueRepository,
	link: BoardLink,
	count: number | null,
	rowId: number | null = null,
): void {
	const earlierCount = queue.getSkippedCount(link.id);
	const total = count === null || earlierCount === null ? null : count + earlierCount;
	queue.enqueueSkipped(link.id, createNotice(link, total), total, Date.now(), rowId);
}

/**
 * Drops a link's oldest queued events where there are too many or they are too old. Returns the rows that are
 * queued afterwards. Must not run while the link's events are being posted.
 */
export function trimBacklog(
	database: DatabaseSync,
	queue: QueueRepository,
	link: BoardLink,
	rows: QueuedRow[],
): QueuedRow[] {
	const events = rows.filter((row) => row.groupKey !== SKIPPED_GROUP_KEY);
	const excessCount = events.length - MAXIMUM_QUEUED_EVENTS;
	const oldestAllowed = Date.now() - MAXIMUM_BACKLOG_AGE_MS;
	const dropped = events.filter((row, i) => i < excessCount || row.queuedAt < oldestAllowed);
	const newestDropped = dropped.at(-1);
	if (!newestDropped) {
		return rows;
	}
	runInTransaction(database, () => {
		queue.delete(dropped.map((row) => row.id));
		recordSkipped(queue, link, dropped.length, newestDropped.id);
	});
	return queue.listRows(link.id);
}
