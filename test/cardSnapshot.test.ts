/**
 * Tests label and check item changes found by comparing snapshots.
 *
 * @author Braydon (Rainnny)
 */
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openDatabase } from "../src/storage/database.js";
import { LinkRepository } from "../src/storage/linkRepository.js";
import { SyncService } from "../src/sync/syncService.js";
import type { TrelloClient } from "../src/trello/trelloClient.js";
import { EVENT_CATEGORIES } from "../src/trello/types.js";
import { FakeTrello } from "./fakeTrello.js";

let database: DatabaseSync;
let links: LinkRepository;
let trello: FakeTrello;
let posts: string[];
let service: SyncService;
let linkId: number;

function createService(): SyncService {
	return new SyncService({
		database,
		links,
		trello: trello as unknown as TrelloClient,
		publish: async (link, events) => {
			posts.push(...events.map((event) => `${link.channelId}: ${event.summary}`));
			return "sent";
		},
		pollIntervalSeconds: 10,
		groupWindowSeconds: 1,
	});
}

const wait = (seconds: number) => vi.advanceTimersByTimeAsync(seconds * 1000);

beforeEach(async () => {
	vi.useFakeTimers();
	vi.setSystemTime(new Date("2027-01-01T00:00:00Z"));
	database = openDatabase(":memory:");
	links = new LinkRepository(database);
	trello = new FakeTrello();
	posts = [];
	const link = links.create({
		guildId: "guild",
		channelId: "channel1",
		boardId: "board1",
		boardName: "Roadmap",
	});
	linkId = link?.id ?? 0;
	service = createService();
	service.start();
	await wait(1);
});

afterEach(async () => {
	await service.stop();
	database.close();
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe("card snapshot comparison", () => {
	it("reports label and check item changes once, but not the first snapshot", async () => {
		await wait(20);
		expect(posts).toEqual([]);
		trello.card.idLabels = ["new"];
		trello.card.checklists = [
			{ id: "list1", name: "Steps", checkItems: [{ id: "item1", name: "uno" }] },
			{
				id: "list2",
				name: "More",
				checkItems: Array.from({ length: 7 }, (_, i) => ({ id: `extra${i}`, name: `${i}` })),
			},
		];
		await wait(30);
		expect(posts).toEqual([
			"channel1: added the label **blue**",
			"channel1: removed the label **Bug**",
			"channel1: renamed the item **one** to **uno** in **Steps**",
			"channel1: added **0**, **1**, **2**, **3**, **4** and 2 more to **More**",
		]);
	});

	it("reports removed items but not removed checklists or unknown cards", async () => {
		trello.card.checklists = [{ id: "list1", name: "Steps", checkItems: [] }];
		await wait(20);
		trello.card.checklists = [];
		await wait(20);
		trello.card = { ...trello.card, id: "card9", idLabels: [] };
		await wait(20);
		expect(posts).toEqual(["channel1: removed **one** from **Steps**"]);
	});

	it("finds changes made while the bot was off", async () => {
		await service.stop();
		trello.card.idLabels = [];
		service = createService();
		service.start();
		await wait(5);
		expect(posts).toEqual(["channel1: removed the label **Bug**"]);
	});

	it("retries a failed snapshot while still delivering actions", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		trello.snapshotFails = true;
		trello.card.idLabels = [];
		trello.comment("hello");
		await wait(15);
		expect(posts).toEqual(["channel1: commented"]);
		trello.snapshotFails = false;
		await wait(15);
		expect(posts).toEqual(["channel1: commented", "channel1: removed the label **Bug**"]);
	});

	it("starts fresh after the categories are enabled again or the link resumes", async () => {
		links.update("guild", linkId, { categories: ["comments"] });
		await wait(2);
		trello.card.idLabels = [];
		links.update("guild", linkId, { categories: [...EVENT_CATEGORIES] });
		await wait(20);
		links.update("guild", linkId, { paused: true });
		await wait(2);
		trello.card.idLabels = ["bug"];
		links.update("guild", linkId, { paused: false });
		await wait(20);
		expect(posts).toEqual([]);
	});

	it("does not give a new link changes that may predate it", async () => {
		await wait(12);
		trello.card.idLabels = [];
		links.create({ guildId: "guild", channelId: "channel2", boardId: "board1", boardName: "Roadmap" });
		await wait(30);
		expect(posts).toEqual(["channel1: removed the label **Bug**"]);
	});
});
