/**
 * Tests polling, queueing and delivery against an in-memory database and a fake Trello.
 *
 * @author Braydon (Rainnny)
 */
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openDatabase } from "../src/storage/database.js";
import { LinkRepository } from "../src/storage/linkRepository.js";
import { SyncService } from "../src/sync/syncService.js";
import type { DeliveryResult } from "../src/sync/types.js";
import type { TrelloClient } from "../src/trello/trelloClient.js";
import { FakeTrello } from "./fakeTrello.js";

let database: DatabaseSync;
let links: LinkRepository;
let trello: FakeTrello;
let attempts: (string | null)[][];
let posts: { channel: string; texts: (string | null)[] }[];
let listNames: (string | undefined)[];
let result: DeliveryResult;
let service: SyncService;

function createService(): SyncService {
	return new SyncService({
		database,
		links,
		trello: trello as unknown as TrelloClient,
		publish: async (link, events) => {
			attempts.push(events.map((event) => event.detail));
			if (result === "sent") {
				listNames.push(...events.map((event) => event.list?.name));
				posts.push({ channel: link.channelId, texts: events.map((event) => event.detail) });
			}
			return result;
		},
		pollIntervalSeconds: 10,
		groupWindowSeconds: 20,
	});
}

function link(channelId = "channel1") {
	const created = links.create({ guildId: "guild", channelId, boardId: "board1", boardName: "Roadmap" });
	if (!created) {
		throw new Error("Link already exists");
	}
	return created;
}

const wait = (seconds: number) => vi.advanceTimersByTimeAsync(seconds * 1000);

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(new Date("2027-01-01T00:00:00Z"));
	vi.spyOn(console, "warn").mockImplementation(() => {});
	database = openDatabase(":memory:");
	links = new LinkRepository(database);
	trello = new FakeTrello();
	posts = [];
	attempts = [];
	listNames = [];
	result = "sent";
	service = createService();
});

afterEach(async () => {
	await service.stop();
	database.close();
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe("SyncService", () => {
	it("never replays history, even for a board already being polled", async () => {
		trello.comment("before any link");
		await wait(5);
		link();
		service.start();
		await wait(5);
		trello.comment("first");
		await wait(40);
		link("channel2");
		await wait(40);
		trello.comment("second");
		await wait(40);
		expect(posts).toEqual([
			{ channel: "channel1", texts: ["first"] },
			{ channel: "channel1", texts: ["second"] },
			{ channel: "channel2", texts: ["second"] },
		]);
	});

	it("groups by card until quiet, capped at ten, and fetches cards only for filtered links", async () => {
		link();
		service.start();
		for (let i = 0; i < 12; i++) {
			await wait(1);
			trello.comment(`${i}`);
		}
		await wait(15);
		expect(posts).toHaveLength(0);
		await wait(30);
		expect(posts.map((post) => post.texts.length)).toEqual([10, 2]);
		expect(trello.cardReads).toBe(0);
	});

	it("flushes a card that never goes quiet", async () => {
		link();
		service.start();
		for (let i = 0; i < 14; i++) {
			await wait(10);
			trello.comment(`${i}`);
		}
		expect(posts.length).toBeGreaterThan(0);
	});

	it("applies list and label filters using the card's current placement", async () => {
		links.update("guild", link().id, { listIds: ["todo"], labelIds: ["bug"] });
		service.start();
		await wait(1);
		trello.comment("matching");
		trello.comment("elsewhere", "card2");
		await wait(40);
		expect(posts).toEqual([{ channel: "channel1", texts: ["matching"] }]);
		// card2 is not among the visible cards, so all cards had to be read.
		expect(trello.cardReads).toBe(1);
	});

	it("updates the stored board name on a rename", async () => {
		const { id } = link();
		service.start();
		await wait(1);
		trello.rename("Plans");
		await wait(10);
		expect(links.get("guild", id)?.boardName).toBe("Plans");
	});

	it("retries with the events kept, across a restart", async () => {
		link();
		result = "retry";
		service.start();
		await wait(1);
		trello.comment("kept");
		await wait(60);
		await service.stop();
		result = "sent";
		service = createService();
		service.start();
		await wait(1);
		expect(posts).toEqual([{ channel: "channel1", texts: ["kept"] }]);
		await wait(60);
		expect(posts).toHaveLength(1);
	});

	it("retries exactly the group it tried before, then posts what arrived since", async () => {
		link();
		result = "retry";
		service.start();
		await wait(1);
		trello.comment("first");
		await wait(35);
		expect(attempts.length).toBeGreaterThan(0);
		trello.comment("second");
		await wait(40);
		expect(attempts.every((texts) => texts.join() === "first")).toBe(true);
		result = "sent";
		await wait(120);
		expect(posts.map((post) => post.texts)).toEqual([["first"], ["second"]]);
	});

	it("names the list a card is in when the action does not", async () => {
		link();
		service.start();
		await wait(1);
		trello.comment("where");
		trello.comment("unknown card", "card9");
		await wait(40);
		expect(listNames).toEqual(["To Do", undefined]);
	});

	it("removes the link when the channel is gone", async () => {
		link();
		result = "gone";
		service.start();
		await wait(1);
		trello.comment("lost");
		await wait(60);
		expect(links.listByGuild("guild")).toEqual([]);
	});

	it("drops changes made while paused", async () => {
		const { id } = link();
		service.start();
		await wait(1);
		trello.comment("queued then paused");
		await wait(12);
		links.update("guild", id, { paused: true });
		await wait(30);
		trello.comment("while paused");
		await wait(1);
		links.update("guild", id, { paused: false });
		await wait(1);
		trello.comment("after resume");
		await wait(40);
		expect(posts).toEqual([{ channel: "channel1", texts: ["after resume"] }]);
	});
});
