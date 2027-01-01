/**
 * Tests how Discord failures become queue decisions, and when a recent message is edited.
 *
 * @author Braydon (Rainnny)
 */
import type { DatabaseSync } from "node:sqlite";
import { type Client, DiscordAPIError } from "discord.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ActivityPublisher } from "../../src/discord/activity/activityPublisher.js";
import { ServerAllowlist } from "../../src/discord/shared/serverAllowlist.js";
import { CardMessageRepository } from "../../src/storage/cardMessageRepository.js";
import { openDatabase } from "../../src/storage/database.js";
import { LinkRepository } from "../../src/storage/linkRepository.js";
import { createEvent, createLink, inspectComponents } from "./fixtures.js";

const send = vi.fn();
const edit = vi.fn();
let channel: { isSendable: () => boolean; send: typeof send; messages: object; lastMessageId: string | null };
let database: DatabaseSync;
let link: ReturnType<typeof createLink>;
const fetchChannel = vi.fn();
const guilds = new Map([["guild1", { available: true }]]);
const client = {
	isReady: () => true,
	guilds: { cache: guilds },
	channels: { fetch: fetchChannel },
} as unknown as Client;

const createApiError = (code: number, status: number) =>
	new DiscordAPIError({ code, message: `Error ${code}` }, code, status, "POST", "https://discord.test", {
		body: undefined,
		files: undefined,
	});

beforeEach(() => {
	database = openDatabase(":memory:");
	const created = new LinkRepository(database).create(createLink());
	link = createLink({ id: created?.id });
	channel = { isSendable: () => true, send, messages: { edit }, lastMessageId: null };
	let sentCount = 0;
	send.mockReset().mockImplementation(async () => {
		channel.lastMessageId = `message${++sentCount}`;
		return { id: channel.lastMessageId };
	});
	edit.mockReset().mockResolvedValue({});
	fetchChannel.mockReset().mockImplementation(async () => channel);
	guilds.set("guild1", { available: true });
	vi.spyOn(console, "warn").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
	database.close();
	vi.useRealTimers();
	vi.restoreAllMocks();
});

// A new publisher each time also shows that nothing relies on memory, as after a restart.
const createPublisher = (allowedGuildIds: string[] = []) =>
	new ActivityPublisher(client, new CardMessageRepository(database), new ServerAllowlist(allowedGuildIds));
const publish = (publisher = createPublisher(), ...events: ReturnType<typeof createEvent>[]) =>
	publisher.publish(link, events.length > 0 ? events : [createEvent()]);
const publishChange = (id: string, overrides: Parameters<typeof createEvent>[0] = {}) =>
	publish(createPublisher(), createEvent({ id, summary: `change ${id}.`, ...overrides }));
const getText = (mock: typeof send | typeof edit) => inspectComponents(mock.mock.lastCall?.at(-1)).text;

describe("publish", () => {
	it("sends without allowing mentions", async () => {
		expect((await publish()).result).toBe("sent");
		expect(send).toHaveBeenCalledWith(expect.objectContaining({ allowedMentions: { parse: [] } }));
	});

	it.each([
		["missing permissions", createApiError(50013, 403), "retry"],
		["missing access", createApiError(50001, 403), "retry"],
		["a server error", createApiError(0, 503), "retry"],
		["a network error", new TypeError("fetch failed"), "retry"],
		["an unknown channel", createApiError(10003, 404), "gone"],
		["a rejected payload", createApiError(50035, 400), "sent"],
	])("maps %s", async (_description, error, expected) => {
		send.mockRejectedValue(error);
		expect((await publish()).result).toBe(expected);
	});

	it("explains failures in plain words", async () => {
		expect((await publishChange("1")).failure).toBeNull();
		send.mockRejectedValue(createApiError(50013, 403));
		expect((await publishChange("2", { card: null })).failure).toBe(
			"The bot is not allowed to post in the channel",
		);
		send.mockRejectedValue(new TypeError("fetch failed"));
		expect((await publishChange("2", { card: null })).failure).toBe(
			"Discord could not be reached (fetch failed)",
		);
	});

	it("maps a deleted channel, a lost server and an outage", async () => {
		fetchChannel.mockRejectedValue(createApiError(10003, 404));
		expect((await publish()).result).toBe("gone");
		guilds.set("guild1", { available: false });
		expect((await publish()).result).toBe("retry");
		guilds.delete("guild1");
		expect((await publish()).result).toBe("gone");
	});

	it("holds changes for a server that is not allowed, even one the bot has left", async () => {
		const publisher = createPublisher(["guild2"]);
		expect((await publish(publisher)).result).toBe("retry");
		guilds.delete("guild1");
		expect((await publish(publisher)).result).toBe("retry");
		expect(send).not.toHaveBeenCalled();
	});

	it("logs a repeated failure once until the channel recovers", async () => {
		const publisher = createPublisher();
		send.mockRejectedValue(createApiError(50013, 403));
		await publish(publisher);
		await publish(publisher);
		expect(console.warn).toHaveBeenCalledTimes(1);
		send.mockResolvedValueOnce({ id: "message" });
		await publish(publisher);
		await publish(publisher, createEvent({ id: "event2" }));
		expect(console.warn).toHaveBeenCalledTimes(2);
	});
});

describe("editing the recent message", () => {
	beforeEach(async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		await publishChange("1");
		send.mockClear();
	});

	const passMinutes = (minutes: number) => vi.setSystemTime(Date.now() + minutes * 60_000);

	it("adds changes to the card's message, asking Discord for the newest one", async () => {
		expect((await publishChange("2")).result).toBe("sent");
		await publishChange("3");
		expect(send).not.toHaveBeenCalled();
		expect(edit).toHaveBeenCalledTimes(2);
		expect(edit.mock.lastCall?.[0]).toBe("message1");
		expect(getText(edit)).toMatch(/change 1.*change 2.*change 3/s);
		expect(fetchChannel).toHaveBeenLastCalledWith("channel1", { force: true });
	});

	it("posts instead when the message is old, not the newest, or about another card", async () => {
		await publishChange("2", { card: { id: "card2", name: "Other", url: null } });
		expect(send).toHaveBeenCalledTimes(1);
		await publishChange("3");
		expect(send).toHaveBeenCalledTimes(2);
		passMinutes(11);
		await publishChange("4");
		expect(send).toHaveBeenCalledTimes(3);
		expect(getText(send)).not.toContain("change 3");
		expect(edit).not.toHaveBeenCalled();
	});

	it("never merges or remembers messages without a card, such as tests", async () => {
		await publishChange("2", { card: null });
		await publishChange("3", { card: null });
		expect(send).toHaveBeenCalledTimes(2);
		expect(edit).not.toHaveBeenCalled();
	});

	it("posts when the changes would not fit", async () => {
		const events = Array.from({ length: 20 }, (_, i) => createEvent({ id: `more${i}` }));
		await publish(createPublisher(), ...events);
		expect(edit).not.toHaveBeenCalled();
		expect(send).toHaveBeenCalledTimes(1);
	});

	it("posts only the new changes when the message was deleted", async () => {
		edit.mockRejectedValue(createApiError(10008, 404));
		expect((await publishChange("2")).result).toBe("sent");
		expect(getText(send)).toContain("change 2");
		expect(getText(send)).not.toContain("change 1");
		edit.mockResolvedValue({});
		await publishChange("3");
		expect(edit.mock.lastCall?.[0]).toBe("message2");
	});

	it("repeats an unconfirmed edit instead of posting, even once it is late", async () => {
		edit.mockRejectedValueOnce(new TypeError("fetch failed"));
		expect((await publishChange("2")).result).toBe("retry");
		passMinutes(30);
		channel.lastMessageId = "someone else's";
		expect((await publishChange("2")).result).toBe("sent");
		expect(edit).toHaveBeenCalledTimes(2);
		expect(send).not.toHaveBeenCalled();
		await publishChange("3");
		expect(getText(send)).not.toContain("change 2");
	});

	it("does not remember a message whose link was moved while it was being posted", async () => {
		send.mockImplementationOnce(async () => {
			new LinkRepository(database).move("guild1", link.id, "channel2");
			return { id: "old channel's" };
		});
		await publishChange("2", { card: { id: "card2", name: "Other", url: null } });
		expect(new CardMessageRepository(database).find(link.id, "card2", 0)).toBeNull();
	});

	it("skips changes the message already shows", async () => {
		expect((await publishChange("1")).result).toBe("sent");
		expect(edit).not.toHaveBeenCalled();
		expect(send).not.toHaveBeenCalled();
	});
});
