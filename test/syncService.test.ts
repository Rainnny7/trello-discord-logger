/**
 * Tests polling, queueing and delivery against an in-memory database and a fake Trello.
 *
 * @author Braydon (Rainnny)
 */
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openDatabase } from "../src/storage/database.js";
import { HealthRepository } from "../src/storage/healthRepository.js";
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
let summaries: string[];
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
				summaries.push(...events.map((event) => event.summary));
				listNames.push(...events.map((event) => event.list?.name));
				posts.push({ channel: link.channelId, texts: events.map((event) => event.detail) });
			}
			return { result, failure: result === "sent" ? null : "No permission" };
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

/** Moves the clock without running what would have happened in between, as if the computer had slept. */
const sleep = (seconds: number) => vi.setSystemTime(Date.now() + seconds * 1000);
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
	summaries = [];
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
		// Labels of cards that are not visible are read once at the start.
		expect(trello.cardReads).toBe(1);
		trello.comment("matching");
		trello.comment("elsewhere", "card2");
		await wait(40);
		expect(posts).toEqual([{ channel: "channel1", texts: ["matching"] }]);
		// card2 is not among the visible cards, so all cards had to be read.
		expect(trello.cardReads).toBe(2);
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

const HOUR = 3600;

describe("backlog limits", () => {
	it("keeps the newest hundred changes and says how many were skipped", async () => {
		link();
		service.start();
		await wait(1);
		for (let i = 0; i < 130; i++) {
			trello.comment(`${i}`, `card${i}`);
		}
		await wait(60);
		expect(summaries[0]).toBe("30 older changes skipped");
		expect(posts.slice(1).map((post) => post.texts[0])).toEqual(
			Array.from({ length: 100 }, (_, i) => `${i + 30}`),
		);
	});

	it("posts the skipped notice on its own when it takes over a row of the group being retried", async () => {
		link();
		result = "retry";
		service.start();
		await wait(1);
		trello.comment("first");
		trello.comment("second");
		await wait(35);
		for (let i = 0; i < 99; i++) {
			trello.comment(`${i}`, `card${i + 10}`);
		}
		await wait(15);
		result = "sent";
		await wait(10 * 60);
		expect(summaries.slice(0, 2)).toEqual(["commented", "1 older change skipped"]);
		expect(posts.slice(0, 2).map((post) => post.texts)).toEqual([["second"], [null]]);
	});

	it("drops queued changes that could not be posted for a day, adding up the notice", async () => {
		const { id } = link();
		result = "retry";
		service.start();
		await wait(1);
		trello.comment("one");
		await wait(60);
		trello.comment("two");
		await wait(60);
		sleep(23 * HOUR);
		await wait(60);
		expect(new HealthRepository(database).get("guild", id)?.queuedCount).toBe(2);
		sleep(HOUR);
		await wait(60);
		trello.comment("new");
		await wait(30);
		expect(new HealthRepository(database).get("guild", id)?.queuedCount).toBe(1);
		result = "sent";
		await wait(10 * 60);
		expect(summaries).toEqual(["2 older changes skipped", "commented"]);
		expect(posts.at(-1)?.texts).toEqual(["new"]);
	});

	it("catches up on at most a day after an outage", async () => {
		link();
		const filtered = link("channel2");
		links.update("guild", filtered.id, { listIds: ["todo"] });
		const uninterested = link("channel3");
		links.update("guild", uninterested.id, { categories: ["members"] });
		service.start();
		await wait(5);
		await service.stop();
		trello.comment("old");
		await wait(48 * HOUR);
		trello.comment("recent");
		await wait(HOUR);
		service = createService();
		service.start();
		await wait(60);
		expect(summaries.toSorted()).toEqual([
			"1 older change skipped",
			"commented",
			"commented",
			"older changes skipped",
		]);
		expect(posts.flatMap((post) => post.texts).filter(Boolean)).toEqual(["recent", "recent"]);
	});

	it("says nothing when nothing was skipped, and does not mistake a quiet board for an outage", async () => {
		link();
		service.start();
		await wait(5);
		const between = vi.spyOn(trello, "getActionsBetween");
		for (let i = 0; i < 3; i++) {
			sleep(10 * HOUR);
			await wait(15);
		}
		expect(between).not.toHaveBeenCalled();
		await service.stop();
		sleep(30 * HOUR);
		service = createService();
		service.start();
		await wait(60);
		expect(between).toHaveBeenCalledTimes(1);
		expect(posts).toEqual([]);
	});
});

describe("health", () => {
	const health = () => new HealthRepository(database);

	beforeEach(() => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		vi.spyOn(console, "log").mockImplementation(() => {});
	});

	it.each([
		[401, /rejected the bot's token/],
		[404, /was not found/],
	])("backs off for ten minutes after a %i, then recovers", async (status, message) => {
		const { id } = link();
		service.start();
		await wait(1);
		const checkedAt = health().get("guild", id)?.lastCheckedAt;
		trello.failure = status;
		await wait(10);
		const failedAt = Date.now();
		const reads = trello.actionReads;
		expect(health().get("guild", id)).toMatchObject({
			lastCheckedAt: checkedAt,
			readProblem: { message: expect.stringMatching(message) },
		});
		await wait(9 * 60);
		expect(trello.actionReads).toBe(reads);
		await wait(70);
		expect(trello.actionReads).toBe(reads + 1);
		expect(health().get("guild", id)?.readProblem?.since).toBeLessThanOrEqual(failedAt);
		trello.comment("during the outage");
		trello.failure = null;
		await wait(11 * 60);
		expect(health().get("guild", id)?.readProblem).toBeNull();
		expect(trello.actionReads).toBeGreaterThan(reads + 2);
		expect(posts.map((post) => post.texts)).toEqual([["during the outage"]]);
	});

	it("reports a partly failed check and clears it on recovery", async () => {
		const { id } = link();
		trello.snapshotFails = true;
		service.start();
		await wait(1);
		expect(health().get("guild", id)).toMatchObject({
			lastCheckedAt: expect.any(Number),
			readProblem: { message: expect.stringMatching(/^Labels and checklist items/) },
		});
		trello.snapshotFails = false;
		await wait(15);
		expect(health().get("guild", id)?.readProblem).toBeNull();
	});

	it("keeps the start of a delivery problem until a post succeeds", async () => {
		const { id } = link();
		link("channel2");
		result = "retry";
		service.start();
		await wait(1);
		trello.comment("stuck");
		await wait(40);
		const first = health().get("guild", id);
		expect(first).toMatchObject({ queuedCount: 1, deliveryProblem: { message: "No permission" } });
		await wait(5 * 60);
		expect(health().get("guild", id)?.deliveryProblem).toEqual(first?.deliveryProblem);
		expect(health().listByGuild("guild").size).toBe(2);
		expect(health().listByGuild("other").size).toBe(0);
		result = "sent";
		await wait(6 * 60);
		expect(health().get("guild", id)).toMatchObject({ queuedCount: 0, deliveryProblem: null });
	});
});

describe("moving a link", () => {
	it("posts waiting changes in the new channel without waiting for the old one's retry", async () => {
		const { id } = link();
		links.update("guild", id, { listIds: ["todo"] });
		result = "retry";
		service.start();
		await wait(1);
		trello.comment("waiting");
		await wait(10 * 60);
		result = "sent";
		expect(links.move("guild", id, "channel2")).toMatchObject({
			result: "moved",
			link: { id, channelId: "channel2", listIds: ["todo"] },
		});
		expect(new HealthRepository(database).get("guild", id)?.deliveryProblem).toBeNull();
		await wait(2);
		expect(posts).toEqual([{ channel: "channel2", texts: ["waiting"] }]);
	});

	it("survives the old channel disappearing while a post to it is running", async () => {
		const { id } = link();
		result = "gone";
		service.start();
		await wait(1);
		trello.comment("in flight");
		const remove = vi.spyOn(links, "remove");
		const publishedTo: string[] = [];
		await service.stop();
		service = new SyncService({
			database,
			links,
			trello: trello as unknown as TrelloClient,
			publish: async ({ channelId }) => {
				publishedTo.push(channelId);
				if (channelId === "channel1") {
					links.move("guild", id, "channel2");
					return { result: "gone", failure: "gone" };
				}
				return { result: "sent", failure: null };
			},
			pollIntervalSeconds: 10,
			groupWindowSeconds: 1,
		});
		service.start();
		await wait(20);
		expect(publishedTo).toEqual(["channel1", "channel2"]);
		expect(remove).not.toHaveBeenCalled();
	});

	it("changes nothing on a conflict or for an unknown link", () => {
		const first = link();
		const second = link("channel2");
		expect(links.move("guild", first.id, "channel2")).toEqual({ result: "conflict", link: second });
		expect(links.get("guild", first.id)?.channelId).toBe("channel1");
		expect(links.move("other", first.id, "channel3")).toEqual({ result: "missing" });
	});
});
