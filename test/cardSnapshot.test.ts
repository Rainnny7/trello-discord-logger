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
			posts.push(
				...events.map((event) => [`${link.channelId}: ${event.summary}`, ...event.items].join(" | ")),
			);
			return { result: "sent", failure: null };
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
			"channel1: Label **blue** added",
			"channel1: Label **Bug** removed",
			"channel1: Item **one** renamed to **uno** in **Steps**",
			"channel1: Added to **More** | 0 | 1 | 2 | 3 | 4 | 5 | 6",
		]);
	});

	it("reports removed items but not removed checklists or unknown cards", async () => {
		trello.card.checklists = [{ id: "list1", name: "Steps", checkItems: [] }];
		await wait(20);
		trello.card.checklists = [];
		await wait(20);
		trello.card = { ...trello.card, id: "card9", idLabels: [] };
		await wait(20);
		expect(posts).toEqual(["channel1: Removed from **Steps** | one"]);
	});

	it("finds changes made while the bot was off", async () => {
		await service.stop();
		trello.card.idLabels = [];
		service = createService();
		service.start();
		await wait(5);
		expect(posts).toEqual(["channel1: Label **Bug** removed"]);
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
		expect(posts).toEqual(["channel1: commented", "channel1: Label **Bug** removed"]);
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
		expect(posts).toEqual(["channel1: Label **Bug** removed"]);
	});

	it("does not give a link made after a restart changes that may predate it", async () => {
		await wait(12);
		await service.stop();
		trello.card.idLabels = [];
		await wait(60);
		links.create({ guildId: "guild", channelId: "channel2", boardId: "board1", boardName: "Roadmap" });
		service = createService();
		service.start();
		await wait(20);
		expect(posts).toEqual(["channel1: Label **Bug** removed"]);
	});

	it("reports labels created on and deleted from the board once, naming new ones straight away", async () => {
		trello.labels.push({ id: "fresh", name: "Fresh", color: "green" });
		trello.card.idLabels = ["bug", "fresh"];
		await wait(20);
		expect(posts).toEqual(["channel1: Label **Fresh** created", "channel1: Label **Fresh** added"]);
		posts.length = 0;
		trello.labels = trello.labels.filter((label) => label.id !== "bug");
		trello.card.idLabels = ["fresh"];
		await wait(20);
		expect(posts).toEqual(["channel1: Label **Bug** deleted"]);
	});

	it("reports due dates and assignees of check items", async () => {
		const setItem = (due: string | null, idMember: string | null) => {
			trello.card.checklists = [
				{ id: "list1", name: "Steps", checkItems: [{ id: "item1", name: "one", due, idMember }] },
			];
		};
		// The first read has neither, which must not count as a change.
		setItem(null, null);
		await wait(15);
		expect(posts).toEqual([]);
		setItem("2027-01-05T00:00:00.000Z", "member1");
		await wait(15);
		setItem("2027-01-06T00:00:00.000Z", "member2");
		await wait(15);
		setItem(null, null);
		await wait(15);
		expect(posts).toEqual([
			"channel1: Due date of **one** in **Steps** set to <t:1799107200:f>",
			"channel1: Item **one** in **Steps** assigned to **Sam**",
			"channel1: Due date of **one** in **Steps** changed to <t:1799193600:f>",
			"channel1: Item **one** in **Steps** reassigned from **Sam** to **Alex**",
			"channel1: Due date of **one** in **Steps** removed",
			"channel1: Item **one** in **Steps** unassigned from **Alex**",
		]);
	});

	it("skips changes that may be very old after a long outage", async () => {
		await service.stop();
		trello.card.idLabels = [];
		await wait(48 * 3600);
		service = createService();
		service.start();
		await wait(20);
		expect(posts).toEqual(["channel1: 1 older change skipped"]);
	});
});

describe("label filters for cards that are gone", () => {
	beforeEach(async () => {
		trello.hiddenCards = [{ id: "card2", idList: "done", idLabels: ["bug"] }];
		links.update("guild", linkId, { categories: ["cards", "moves"], labelIds: ["bug"] });
		await wait(20);
	});

	it("still reports deletions and moves to another board, by the labels last seen", async () => {
		const reads = trello.cardReads;
		trello.cardVisible = false;
		trello.moveCardAway();
		trello.hiddenCards = [];
		trello.deleteCard("card2");
		trello.deleteCard("unlabelled");
		await wait(20);
		expect(posts).toEqual(["channel1: moved the card to another board", "channel1: deleted the card"]);
		expect(trello.cardReads).toBe(reads);
	});

	it("remembers the labels of a card archived long before it is deleted", async () => {
		trello.cardVisible = false;
		trello.hiddenCards.push(trello.card);
		await wait(60);
		trello.hiddenCards = [];
		trello.deleteCard();
		await wait(20);
		expect(posts).toEqual(["channel1: deleted the card"]);
	});
});
