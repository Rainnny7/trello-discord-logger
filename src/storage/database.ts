/**
 * Opens the SQLite database and creates its tables.
 *
 * @author Braydon (Rainnny)
 */
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

// Link ids are AUTOINCREMENT so a removed link's id is never handed to a new one while work still refers to it.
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
`;

/** Opens (or creates) the database file, or an in-memory one for ":memory:". */
export function openDatabase(path: string): DatabaseSync {
	if (path !== ":memory:") {
		mkdirSync(dirname(path), { recursive: true });
	}
	const database = new DatabaseSync(path);
	database.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
	database.exec(SCHEMA);
	return database;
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
