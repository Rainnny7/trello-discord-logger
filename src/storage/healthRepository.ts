/**
 * SQLite storage for whether boards can be read and channels posted to, so that problems can be shown.
 *
 * @author Braydon (Rainnny)
 */
import type { DatabaseSync, SQLOutputValue } from "node:sqlite";
import { SKIPPED_GROUP_KEY } from "./queueRepository.js";
import type { HealthStore, LinkHealth, LinkProblem } from "./types.js";

function toProblem(
	message: SQLOutputValue | undefined,
	since: SQLOutputValue | undefined,
): LinkProblem | null {
	return message ? { message: String(message), since: Number(since) } : null;
}

function toHealth(row: Record<string, SQLOutputValue>): LinkHealth {
	return {
		lastCheckedAt: row.checked_at === null ? null : Number(row.checked_at),
		readProblem: toProblem(row.read_error, row.read_error_since),
		deliveryProblem: toProblem(row.delivery_error, row.delivery_error_since),
		queuedCount: Number(row.queued_count),
	};
}

// Takes the notice group, then the server.
const SELECT_HEALTH = `
	SELECT links.id, board_health.checked_at, board_health.error AS read_error,
		board_health.error_since AS read_error_since, delivery_errors.error AS delivery_error,
		delivery_errors.since AS delivery_error_since,
		(SELECT COUNT(*) FROM queued_events WHERE link_id = links.id AND group_key <> ?) AS queued_count
	FROM links
	LEFT JOIN board_health ON board_health.board_id = links.board_id
	LEFT JOIN delivery_errors ON delivery_errors.link_id = links.id
	WHERE links.guild_id = ?`;

/** Records problems while syncing and reports them per link. */
export class HealthRepository implements HealthStore {
	readonly #database: DatabaseSync;

	constructor(database: DatabaseSync) {
		this.#database = database;
	}

	get(guildId: string, linkId: number): LinkHealth | null {
		const row = this.#database
			.prepare(`${SELECT_HEALTH} AND links.id = ?`)
			.get(SKIPPED_GROUP_KEY, guildId, linkId);
		return row ? toHealth(row) : null;
	}

	listByGuild(guildId: string): Map<number, LinkHealth> {
		const rows = this.#database.prepare(SELECT_HEALTH).all(SKIPPED_GROUP_KEY, guildId);
		return new Map(rows.map((row) => [Number(row.id), toHealth(row)]));
	}

	/** Local time of the board's last successful check, or null if there was none. */
	getCheckedAt(boardId: string): number | null {
		const row = this.#database
			.prepare("SELECT checked_at FROM board_health WHERE board_id = ?")
			.get(boardId);
		return row?.checked_at ? Number(row.checked_at) : null;
	}

	/** Records a successful check, which ends any read problem unless part of the board still failed. */
	recordCheck(boardId: string, checkedAt: number, partialProblem: string | null): void {
		this.#database
			.prepare(
				`INSERT INTO board_health (board_id, checked_at, error, error_since) VALUES (?1, ?2, ?3, IIF(?3 IS NULL, NULL, ?2))
				ON CONFLICT (board_id) DO UPDATE SET checked_at = excluded.checked_at, error = excluded.error,
				error_since = IIF(excluded.error IS NULL, NULL, COALESCE(error_since, excluded.error_since))`,
			)
			.run(boardId, checkedAt, partialProblem);
	}

	/** Records that a board could not be read. The start of an ongoing problem is kept. */
	recordReadProblem(boardId: string, message: string, failedAt: number): void {
		this.#database
			.prepare(
				`INSERT INTO board_health (board_id, error, error_since) VALUES (?, ?, ?)
				ON CONFLICT (board_id) DO UPDATE SET error = excluded.error,
				error_since = COALESCE(error_since, excluded.error_since)`,
			)
			.run(boardId, message, failedAt);
	}

	/** Records that a link could not be posted to, unless it was removed. Keeps the start of the problem. */
	recordDeliveryProblem(linkId: number, message: string, failedAt: number): void {
		this.#database
			.prepare(
				`INSERT INTO delivery_errors (link_id, error, since) SELECT id, ?, ? FROM links WHERE id = ?
				ON CONFLICT (link_id) DO UPDATE SET error = excluded.error`,
			)
			.run(message, failedAt, linkId);
	}

	clearDeliveryProblem(linkId: number): void {
		this.#database.prepare("DELETE FROM delivery_errors WHERE link_id = ?").run(linkId);
	}

	/** Forgets boards that no unpaused link uses, because they are no longer checked. */
	deleteUnused(): void {
		this.#database.exec(
			"DELETE FROM board_health WHERE board_id NOT IN (SELECT board_id FROM links WHERE paused = 0)",
		);
	}
}
