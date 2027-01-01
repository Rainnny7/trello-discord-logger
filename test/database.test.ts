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
import { SnapshotRepository } from "../src/storage/snapshotRepository.js";
import { CardSnapshotWatcher } from "../src/sync/cardSnapshot.js";
import type { TrelloClient } from "../src/trello/trelloClient.js";
import { FakeTrello } from "./fakeTrello.js";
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

/** Takes the columns added since the first version away again, as in a database that was never upgraded. */
const downgrade = () =>
	database.exec(
		`ALTER TABLE queued_events DROP COLUMN skipped_count;
		ALTER TABLE board_snapshots DROP COLUMN read_at;
		PRAGMA user_version = 0;`,
	);

describe("openDatabase", () => {
	it("upgrades events queued by the first version, once", () => {
		const insert = database.prepare(
			"INSERT INTO queued_events (link_id, action_id, group_key, event, queued_at) VALUES (?, ?, ?, ?, 0)",
		);
		const { kind: _kind, list: _list, items: _items, ...oldEvent } = boardEvent("1");
		const someone = { id: "unknown", name: "Someone", avatarUrl: null };
		insert.run(linkId, "1", "member1:card1", JSON.stringify(oldEvent));
		insert.run(linkId, "2", "unknown:", JSON.stringify({ ...oldEvent, card: null, actor: someone }));
		downgrade();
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

describe("snapshot upgrade", () => {
	it("keeps what was known, without reporting what was not as changes", async () => {
		const trello = new FakeTrello();
		trello.card.checklists = [
			{
				id: "list1",
				name: "Steps",
				checkItems: [
					{ id: "item1", name: 'say "hi"', due: "2027-01-05T00:00:00.000Z", idMember: "member1" },
				],
			},
		];
		downgrade();
		const insert = database.prepare("INSERT INTO board_snapshots (board_id, snapshot) VALUES (?, ?)");
		const card = { labelIds: ["bug", "new"], checklists: { list1: { item1: 'say "hi"' }, empty: {} } };
		insert.run("board1", JSON.stringify({ card1: card }));
		insert.run("board2", "{}");
		reopen();

		const snapshots = new SnapshotRepository(database);
		expect(snapshots.get("board2")?.snapshot.cards).toEqual({});
		expect(snapshots.get("board1")?.snapshot).toEqual({
			labels: null,
			hiddenCardLabels: null,
			cards: {
				card1: {
					labelIds: ["bug", "new"],
					checklists: { list1: { item1: { name: 'say "hi"' } }, empty: {} },
				},
			},
		});
		const watcher = new CardSnapshotWatcher(trello as unknown as TrelloClient, snapshots);
		const needs = { boardLabels: true, hiddenCardLabels: true };
		const changes = await watcher.read("board1", "Roadmap", needs);
		expect(changes.events.map((event) => event.summary)).toEqual(["Label **blue** removed"]);
		expect(changes.baselineAt).toBeGreaterThan(Date.now() - 60_000);
		watcher.save("board1", changes);
		reopen();
		const repeated = new CardSnapshotWatcher(
			trello as unknown as TrelloClient,
			new SnapshotRepository(database),
		);
		expect((await repeated.read("board1", "Roadmap", needs)).events).toEqual([]);
	});
});

describe("CardMessageRepository", () => {
	const message = {
		channelId: "channel",
		cardId: "card1",
		messageId: "m",
		events: [boardEvent("1")],
		pendingEvents: [],
	};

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
