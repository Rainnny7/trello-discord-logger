/**
 * SQLite storage for board cursors and the events waiting to be posted.
 *
 * @author Braydon (Rainnny)
 */
import type { DatabaseSync } from "node:sqlite";
import type { BoardEvent } from "../trello/types.js";

/** The parts of a queued event needed to decide what to post next. */
export interface QueuedRow {
	id: number;
	linkId: number;
	groupKey: string;
	queuedAt: number;
}

/** Keeps sync progress on disk so that a restart neither loses nor repeats changes. */
export class QueueRepository {
	readonly #database: DatabaseSync;

	constructor(database: DatabaseSync) {
		this.#database = database;
	}

	/** The action id or ISO date a board has been read up to. */
	getCursor(boardId: string): string | null {
		const row = this.#database.prepare("SELECT since FROM board_cursors WHERE board_id = ?").get(boardId);
		return row ? String(row.since) : null;
	}

	setCursor(boardId: string, since: string): void {
		this.#database
			.prepare(
				`INSERT INTO board_cursors (board_id, since) VALUES (?, ?)
				ON CONFLICT (board_id) DO UPDATE SET since = excluded.since`,
			)
			.run(boardId, since);
	}

	/** Forgets cursors of boards that no unpaused link uses, so they start fresh if linked again. */
	deleteUnusedCursors(): void {
		this.#database.exec(
			"DELETE FROM board_cursors WHERE board_id NOT IN (SELECT board_id FROM links WHERE paused = 0)",
		);
	}

	/** Queues an event for a link, ignoring one that is already queued. */
	enqueue(linkId: number, groupKey: string, event: BoardEvent, queuedAt: number): void {
		this.#database
			.prepare(
				`INSERT OR IGNORE INTO queued_events (link_id, action_id, group_key, event, queued_at)
				VALUES (?, ?, ?, ?, ?)`,
			)
			.run(linkId, event.id, groupKey, JSON.stringify(event), queuedAt);
	}

	/** Every queued row, oldest first, without the event bodies. */
	listRows(): QueuedRow[] {
		return this.#database
			.prepare("SELECT id, link_id, group_key, queued_at FROM queued_events ORDER BY id")
			.all()
			.map((row) => ({
				id: Number(row.id),
				linkId: Number(row.link_id),
				groupKey: String(row.group_key),
				queuedAt: Number(row.queued_at),
			}));
	}

	getEvents(rowIds: number[]): BoardEvent[] {
		const statement = this.#database.prepare("SELECT event FROM queued_events WHERE id = ?");
		return rowIds.flatMap((rowId) => {
			const row = statement.get(rowId);
			return row ? [JSON.parse(String(row.event)) as BoardEvent] : [];
		});
	}

	delete(rowIds: number[]): void {
		const statement = this.#database.prepare("DELETE FROM queued_events WHERE id = ?");
		for (const rowId of rowIds) {
			statement.run(rowId);
		}
	}
}
