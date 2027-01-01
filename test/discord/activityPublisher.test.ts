/**
 * Tests how Discord failures become queue decisions.
 *
 * @author Braydon (Rainnny)
 */
import { type Client, DiscordAPIError } from "discord.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ActivityPublisher } from "../../src/discord/activity/activityPublisher.js";
import { createEvent, createLink } from "./fixtures.js";

const send = vi.fn();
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
	send.mockReset().mockResolvedValue({});
	fetchChannel.mockReset().mockResolvedValue({ isSendable: () => true, send });
	guilds.set("guild1", { available: true });
	vi.spyOn(console, "warn").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
	vi.restoreAllMocks();
});

const publish = (publisher = new ActivityPublisher(client)) =>
	publisher.publish(createLink(), [createEvent()]);

describe("publish", () => {
	it("sends without allowing mentions", async () => {
		expect(await publish()).toBe("sent");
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
		expect(await publish()).toBe(expected);
	});

	it("maps a deleted channel, a lost server and an outage", async () => {
		fetchChannel.mockRejectedValue(createApiError(10003, 404));
		expect(await publish()).toBe("gone");
		guilds.set("guild1", { available: false });
		expect(await publish()).toBe("retry");
		guilds.delete("guild1");
		expect(await publish()).toBe("gone");
	});

	it("sends again without the avatar when Discord rejects the message", async () => {
		send.mockRejectedValueOnce(createApiError(50035, 400));
		expect(await publish()).toBe("sent");
		expect(send).toHaveBeenCalledTimes(2);
		expect(console.error).not.toHaveBeenCalled();
	});

	it("logs a repeated failure once until the channel recovers", async () => {
		const publisher = new ActivityPublisher(client);
		send.mockRejectedValue(createApiError(50013, 403));
		await publish(publisher);
		await publish(publisher);
		expect(console.warn).toHaveBeenCalledTimes(1);
		send.mockResolvedValueOnce({});
		await publish(publisher);
		await publish(publisher);
		expect(console.warn).toHaveBeenCalledTimes(2);
	});
});
