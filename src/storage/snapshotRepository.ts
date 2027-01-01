/**
 * SQLite storage for the last seen labels and check items of each board.
 *
 * @author Braydon (Rainnny)
 */
import type { DatabaseSync } from "node:sqlite";
import type { TrelloLabel } from "../trello/types.js";

/** A remembered check item. A missing due date or assignee is not known, which is not the same as none. */
export interface CheckItemSnapshot {
	name: string;
	due?: string | null;
	idMember?: string | null;
}

/** A remembered card. Check items are keyed by checklist id, then item id. */
export interface CardSnapshot {
	labelIds: string[];
	checklists: Record<string, Record<string, CheckItemSnapshot>>;
}

/** What is remembered of a board. */
export interface BoardSnapshot {
	/** Visible cards by id. */
	cards: Record<string, CardSnapshot>;
	/** The board's labels by id, or null if they have not been read. */
	labels: Record<string, Pick<TrelloLabel, "name" | "color">> | null;
	/**
	 * Labels of cards that are archived, or in an archived list, by card id. Trello says nothing about a
	 * card's labels once it is deleted, and a card must be archived first. Null if no link needs them.
	 */
	hiddenCardLabels: Record<string, string[]> | null;
}

/** A snapshot and the local time it was read. */
export interface StoredSnapshot {
	snapshot: BoardSnapshot;
	readAt: number;
}

/** Keeps snapshots on disk so that changes made while the bot was off are still found. */
export class SnapshotRepository {
	readonly #database: DatabaseSync;

	constructor(database: DatabaseSync) {
		this.#database = database;
	}

	get(boardId: string): StoredSnapshot | null {
		const row = this.#database
			.prepare("SELECT snapshot, read_at FROM board_snapshots WHERE board_id = ?")
			.get(boardId);
		return row ? { snapshot: JSON.parse(String(row.snapshot)), readAt: Number(row.read_at) } : null;
	}

	set(boardId: string, { snapshot, readAt }: StoredSnapshot): void {
		this.#database
			.prepare(
				`INSERT INTO board_snapshots (board_id, snapshot, read_at) VALUES (?, ?, ?)
				ON CONFLICT (board_id) DO UPDATE SET snapshot = excluded.snapshot, read_at = excluded.read_at`,
			)
			.run(boardId, JSON.stringify(snapshot), readAt);
	}

	/** Forgets boards where no unpaused link needs a snapshot, so that needing one again starts fresh. */
	deleteUnused(): void {
		this.#database.exec(
			`DELETE FROM board_snapshots WHERE board_id NOT IN (
				SELECT links.board_id FROM links, json_each(links.categories) AS category
				WHERE links.paused = 0 AND (
					category.value IN ('labels', 'checklists')
					OR (category.value IN ('cards', 'moves') AND links.label_ids <> '[]')
				)
			)`,
		);
	}
}
