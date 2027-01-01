/**
 * SQLite storage for the last seen labels and check items of each board's cards.
 *
 * @author Braydon (Rainnny)
 */
import type { DatabaseSync } from "node:sqlite";

/** What is remembered per card, keyed by card id. Check item names are keyed by checklist then item id. */
export type BoardSnapshot = Record<
	string,
	{ labelIds: string[]; checklists: Record<string, Record<string, string>> }
>;

/** Keeps snapshots on disk so that changes made while the bot was off are still found. */
export class SnapshotRepository {
	readonly #database: DatabaseSync;

	constructor(database: DatabaseSync) {
		this.#database = database;
	}

	get(boardId: string): BoardSnapshot | null {
		const row = this.#database
			.prepare("SELECT snapshot FROM board_snapshots WHERE board_id = ?")
			.get(boardId);
		return row ? JSON.parse(String(row.snapshot)) : null;
	}

	/** Stores the snapshot, writing nothing if it has not changed. */
	set(boardId: string, snapshot: BoardSnapshot): void {
		this.#database
			.prepare(
				`INSERT INTO board_snapshots (board_id, snapshot) VALUES (?, ?)
				ON CONFLICT (board_id) DO UPDATE SET snapshot = excluded.snapshot
				WHERE snapshot IS NOT excluded.snapshot`,
			)
			.run(boardId, JSON.stringify(snapshot));
	}

	/** Forgets boards where no unpaused link wants labels or checklists, so enabling them starts fresh. */
	deleteUnused(): void {
		this.#database.exec(
			`DELETE FROM board_snapshots WHERE board_id NOT IN (
				SELECT links.board_id FROM links, json_each(links.categories) AS category
				WHERE links.paused = 0 AND category.value IN ('labels', 'checklists')
			)`,
		);
	}
}
