/**
 * Opens the SQLite database, creates its tables and upgrades stored data.
 *
 * @author Braydon (Rainnny)
 */
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

// Link ids are AUTOINCREMENT so a removed link's id is never handed to a new one while work still refers to it.
// Tables are listed as they were first released. Later changes to one belong in MIGRATIONS.
const SCHEMA = `
	CREATE TABLE IF NOT EXISTS links (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		guild_id TEXT NOT NULL,
		channel_id TEXT NOT NULL,
		board_id TEXT NOT NULL,
		board_name TEXT NOT NULL,
		categories TEXT NOT NULL,
		list_ids TEXT NOT NULL DEFAULT '[]',
		label_ids TEXT NOT NULL DEFAULT '[]',
		paused INTEGER NOT NULL DEFAULT 0,
		starts_at INTEGER NOT NULL,
		UNIQUE (channel_id, board_id)
	);
	CREATE TABLE IF NOT EXISTS board_cursors (
		board_id TEXT PRIMARY KEY,
		since TEXT NOT NULL
	);
	CREATE TABLE IF NOT EXISTS board_snapshots (
		board_id TEXT PRIMARY KEY,
		snapshot TEXT NOT NULL
	);
	CREATE TABLE IF NOT EXISTS queued_events (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		link_id INTEGER NOT NULL REFERENCES links (id) ON DELETE CASCADE,
		action_id TEXT NOT NULL,
		group_key TEXT NOT NULL,
		event TEXT NOT NULL,
		queued_at INTEGER NOT NULL,
		UNIQUE (link_id, action_id)
	);
	CREATE TABLE IF NOT EXISTS card_messages (
		link_id INTEGER NOT NULL REFERENCES links (id) ON DELETE CASCADE,
		card_id TEXT NOT NULL,
		message_id TEXT NOT NULL,
		events TEXT NOT NULL,
		pending_events TEXT NOT NULL,
		posted_at INTEGER NOT NULL,
		PRIMARY KEY (link_id, card_id)
	);
	CREATE TABLE IF NOT EXISTS board_health (
		board_id TEXT PRIMARY KEY,
		checked_at INTEGER,
		error TEXT,
		error_since INTEGER
	);
	CREATE TABLE IF NOT EXISTS delivery_errors (
		link_id INTEGER PRIMARY KEY REFERENCES links (id) ON DELETE CASCADE,
		error TEXT NOT NULL,
		since INTEGER NOT NULL
	);
`;

// One-way data upgrades. The position of the last one run is kept in the file's user_version.
const MIGRATIONS = [
	// Events are grouped by card rather than by person, and have no actor if Trello does not name one.
	`UPDATE queued_events SET
		group_key = COALESCE(json_extract(event, '$.card.id'), ''),
		event = json_set(event, '$.kind', NULL, '$.list', NULL, '$.items', json('[]'));
	UPDATE queued_events SET event = json_set(event, '$.actor', NULL)
		WHERE json_extract(event, '$.actor.name') = 'Someone';`,
	// Skipped changes are queued as a notice with their number. Snapshots gain their read time, board labels,
	// labels of hidden cards, and check item due dates and assignees. What an old snapshot does not know is
	// left out or null, so that the next comparison does not report it as a change.
	`ALTER TABLE queued_events ADD COLUMN skipped_count INTEGER;
	ALTER TABLE board_snapshots ADD COLUMN read_at INTEGER NOT NULL DEFAULT 0;
	UPDATE board_snapshots SET
		read_at = CAST(unixepoch('now', 'subsec') * 1000 AS INTEGER),
		snapshot = json_object('labels', NULL, 'hiddenCardLabels', NULL, 'cards', json((
			SELECT json_group_object(card.key, json_object(
				'labelIds', json(card.value -> '$.labelIds'),
				'checklists', json((
					SELECT json_group_object(checklist.key, json((
						SELECT json_group_object(item.key, json_object('name', item.value))
						FROM json_each(checklist.value) AS item
					)))
					FROM json_each(card.value, '$.checklists') AS checklist
				))
			))
			FROM json_each(board_snapshots.snapshot) AS card
		)));`,
];

/** Opens (or creates) the database file, or an in-memory one for ":memory:". */
export function openDatabase(path: string): DatabaseSync {
	if (path !== ":memory:") {
		mkdirSync(dirname(path), { recursive: true });
	}
	const database = new DatabaseSync(path);
	database.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
	database.exec(SCHEMA);
	migrate(database);
	return database;
}

function migrate(database: DatabaseSync): void {
	const version = Number(database.prepare("PRAGMA user_version").get()?.user_version);
	for (const [position, migration] of MIGRATIONS.entries()) {
		if (position >= version) {
			runInTransaction(database, () => {
				database.exec(migration);
				database.exec(`PRAGMA user_version = ${position + 1}`);
			});
		}
	}
}

/** Runs the work atomically: all of its writes are kept, or none are. */
export function runInTransaction<Result>(database: DatabaseSync, work: () => Result): Result {
	database.exec("BEGIN IMMEDIATE");
	try {
		const result = work();
		database.exec("COMMIT");
		return result;
	} catch (error) {
		database.exec("ROLLBACK");
		throw error;
	}
}
