/**
 * Tests startup warnings and giving up when Discord ends the connection for good.
 *
 * @author Braydon (Rainnny)
 */
import { Client, Events } from "discord.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DiscordBot, type DiscordBotOptions } from "../../src/discord/discordBot.js";

const onDisconnected = vi.fn();
const removeByGuild = vi.fn();
let client: Client;

beforeEach(() => {
	onDisconnected.mockReset();
	removeByGuild.mockReset();
	vi.spyOn(Client.prototype, "login").mockImplementation(async function (this: Client) {
		client = this;
		return "";
	});
	for (const method of ["log", "warn", "error"] as const) {
		vi.spyOn(console, method).mockImplementation(() => {});
	}
});

afterEach(() => vi.restoreAllMocks());

/** Starts the bot in one server, without connecting to Discord. */
async function start(allowedGuildIds: string[], botPublic: boolean): Promise<string> {
	const bot = new DiscordBot({
		token: "token",
		links: { removeByGuild },
		allowedGuildIds,
		onDisconnected,
	} as unknown as DiscordBotOptions);
	const started = bot.start();
	client.emit(Events.ClientReady, {
		user: { tag: "Logger#0001" },
		application: { commands: { set: vi.fn() }, fetch: async () => ({ botPublic }) },
		guilds: { cache: new Map([["guild1", { id: "guild1", name: "Home" }]]) },
		generateInvite: () => "https://discord.test",
	} as unknown as Client<true>);
	await started;
	return vi.mocked(console.warn).mock.calls.flat().join("\n");
}

describe("DiscordBot", () => {
	it("gives up only when Discord will not let it reconnect", async () => {
		await start([], false);
		client.emit(Events.ShardReconnecting, 0);
		client.emit(Events.ShardError, new Error("socket hang up"), 0);
		client.emit(Events.Error, new Error("socket hang up"));
		expect(onDisconnected).not.toHaveBeenCalled();
		client.emit(Events.ShardDisconnect, { code: 4004, reason: "", wasClean: true }, 0);
		expect(onDisconnected).toHaveBeenCalledTimes(1);
		expect(console.error).toHaveBeenLastCalledWith(
			expect.stringContaining("AuthenticationFailed (4004)"),
		);
	});

	it("warns when anyone can add it", async () => {
		expect(await start([], true)).toContain("connect your Trello boards");
		vi.mocked(console.warn).mockClear();
		expect(await start(["guild1"], true)).toMatch(/This bot is public(?!.*connect your)/);
		vi.mocked(console.warn).mockClear();
		expect(await start([], false)).toBe("");
	});

	it("reports servers that are not allowed without deleting their links", async () => {
		expect(await start(["guild2"], false)).toContain("Ignoring server Home (guild1)");
		client.emit(Events.GuildCreate, { id: "guild3", name: "New" } as never);
		expect(console.warn).toHaveBeenLastCalledWith(expect.stringContaining("New (guild3)"));
		expect(removeByGuild).not.toHaveBeenCalled();
	});
});
