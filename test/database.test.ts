/**
 * Tests upgrading stored data and cleaning up card messages.
 *
 * @author Braydon (Rainnny)
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CardMessageRepository } from "../src/storage/cardMessageRepository.js";
import { openDatabase } from "../src/storage/database.js";
import { LinkRepository } from "../src/storage/linkRepository.js";
import { QueueRepository } from "../src/storage/queueRepository.js";
import { boardEvent } from "./fixtures.js";

let directory: string;
let database: DatabaseSync;
let linkId: number;

const reopen = () => {
	database.close();
	database = openDatabase(join(directory, "test.db"));
};

beforeEach(() => {
	directory = mkdtempSync(join(tmpdir(), "trello-logger-"));
	database = openDatabase(join(directory, "test.db"));
	const link = { guildId: "guild", channelId: "channel", boardId: "board1", boardName: "Roadmap" };
	linkId = new LinkRepository(database).create(link)?.id ?? 0;
});

afterEach(() => {
	database.close();
	rmSync(directory, { recursive: true });
});

describe("openDatabase", () => {
	it("upgrades events queued by the first version, once", () => {
		const insert = database.prepare(
			"INSERT INTO queued_events (link_id, action_id, group_key, event, queued_at) VALUES (?, ?, ?, ?, 0)",
		);
		const { kind: _kind, list: _list, items: _items, ...oldEvent } = boardEvent("1");
		const someone = { id: "unknown", name: "Someone", avatarUrl: null };
		insert.run(linkId, "1", "member1:card1", JSON.stringify(oldEvent));
		insert.run(linkId, "2", "unknown:", JSON.stringify({ ...oldEvent, card: null, actor: someone }));
		database.exec("PRAGMA user_version = 0");
		reopen();
		const queue = new QueueRepository(database);
		const rows = queue.listRows();
		expect(rows.map((row) => row.groupKey)).toEqual(["card1", ""]);
		const [named, unnamed] = queue.getEvents(rows.map((row) => row.id));
		expect(named).toMatchObject({ kind: null, list: null, items: [], actor: { name: "Sam" } });
		expect(unnamed?.actor).toBeNull();

		queue.enqueue(linkId, "kept", boardEvent("3"), 0);
		reopen();
		expect(new QueueRepository(database).listRows().at(-1)?.groupKey).toBe("kept");
	});
});

describe("CardMessageRepository", () => {
	const message = { cardId: "card1", messageId: "m", events: [boardEvent("1")], pendingEvents: [] };

	it("survives a restart and disappears with its link", () => {
		new CardMessageRepository(database).save({ ...message, linkId, postedAt: 100 });
		reopen();
		const messages = new CardMessageRepository(database);
		expect(messages.find(linkId, "card1", 100)).toEqual({ ...message, linkId, postedAt: 100 });
		expect(messages.find(linkId, "card1", 101)).toBeNull();
		new LinkRepository(database).remove("guild", linkId);
		expect(messages.find(linkId, "card1", 0)).toBeNull();
		// A post can finish after its link was removed.
		messages.save({ ...message, linkId, postedAt: 100 });
		expect(messages.find(linkId, "card1", 0)).toBeNull();
	});

	it("forgets old messages except those with an unconfirmed edit", () => {
		const messages = new CardMessageRepository(database);
		messages.save({ ...message, linkId, postedAt: 100 });
		messages.save({
			...message,
			linkId,
			cardId: "card2",
			pendingEvents: [boardEvent("2")],
			postedAt: 100,
		});
		messages.deleteStale(101);
		expect(messages.find(linkId, "card1", 0)).toBeNull();
		expect(messages.find(linkId, "card2", 999)).not.toBeNull();
	});
});
