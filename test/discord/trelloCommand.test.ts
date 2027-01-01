/**
 * Tests the /trello subcommands and board suggestions.
 *
 * @author Braydon (Rainnny)
 */
import type { DatabaseSync } from "node:sqlite";
import type { AutocompleteInteraction, ChatInputCommandInteraction } from "discord.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ActivityPublisher } from "../../src/discord/activity/activityPublisher.js";
import { TrelloCommand } from "../../src/discord/command/trelloCommand.js";
import { LINK_PICKER_ID } from "../../src/discord/panel/customId.js";
import { PanelController } from "../../src/discord/panel/panelController.js";
import { openDatabase } from "../../src/storage/database.js";
import { HealthRepository } from "../../src/storage/healthRepository.js";
import { LinkRepository } from "../../src/storage/linkRepository.js";
import { createGuild, createLink } from "./fixtures.js";

const EMOJI_NAME = "😀".repeat(120);
const boards = [
	{ id: "board1", name: "Roadmap" },
	{ id: "board2", name: "Twin" },
	{ id: "board3", name: "Twin" },
	{ id: "board4", name: EMOJI_NAME },
];
const guild = createGuild("guild1", { channel1: {}, channel2: {}, blocked: { permissions: [] } });
const getBoards = vi.fn();
let database: DatabaseSync;
let links: LinkRepository;
let health: HealthRepository;
let command: TrelloCommand;

beforeEach(() => {
	database = openDatabase(":memory:");
	links = new LinkRepository(database);
	health = new HealthRepository(database);
	getBoards.mockReset().mockResolvedValue(boards);
	const trello = { getBoards, getLists: async () => [], getLabels: async () => [] };
	const panels = new PanelController(links, health, trello, {} as ActivityPublisher);
	command = new TrelloCommand(links, health, trello, panels);
});

afterEach(() => {
	database.close();
	vi.restoreAllMocks();
});

/** Runs a subcommand in channel1 and returns the answer as JSON. */
async function run(subcommand: string, board = "", channelId: string | null = null): Promise<string> {
	const editReply = vi.fn();
	await command.execute({
		guild,
		guildId: guild.id,
		channelId: "channel1",
		options: {
			getSubcommand: () => subcommand,
			getString: () => board,
			getChannel: () => (channelId ? { id: channelId } : null),
		},
		deferReply: vi.fn(),
		editReply,
	} as unknown as ChatInputCommandInteraction<"cached">);
	return JSON.stringify(editReply.mock.lastCall?.[0]);
}

describe("connect", () => {
	it("uses the current channel unless another is chosen", async () => {
		expect(await run("connect", "board1")).toContain("✅ Connected");
		await run("connect", "Roadmap", "channel2");
		expect(links.listByGuild("guild1").map(({ channelId }) => channelId)).toEqual([
			"channel1",
			"channel2",
		]);
	});

	it("opens the existing link instead of connecting twice", async () => {
		await run("connect", "board1");
		expect(await run("connect", "board1")).toContain("already connected");
		expect(links.listByGuild("guild1")).toHaveLength(1);
	});

	it("refuses blocked channels and unknown or ambiguous boards", async () => {
		await expect(run("connect", "board1", "blocked")).rejects.toThrow("I can't post in <#blocked>");
		await expect(run("connect", "Nope")).rejects.toThrow("can't find a board");
		await expect(run("connect", "Twin")).rejects.toThrow("Several boards");
		vi.spyOn(console, "warn").mockImplementation(() => {});
		getBoards.mockRejectedValue(new Error("down"));
		await expect(run("connect", "board1")).rejects.toThrow("couldn't reach Trello");
		expect(links.listByGuild("guild1")).toEqual([]);
	});
});

describe("list and manage", () => {
	it("show only this server's links, with their health", async () => {
		links.create(createLink());
		links.create(createLink({ guildId: "guild2", channelId: "channel3", boardName: "Secret" }));
		health.recordReadProblem("board1", "Trello could not be reached", 5_000);
		const overview = await run("list");
		expect(overview).toContain("Connected boards (1)");
		expect(overview).toContain("⚠️ Trello could not be reached · since <t:5:f>");
		expect(overview).not.toContain("🟢");
		expect(overview).not.toContain("Secret");
		expect(await run("manage")).toContain("Changes to log");
	});

	it("let a person choose between several links, even with long emoji names", async () => {
		links.create(createLink({ boardName: EMOJI_NAME }));
		links.create(createLink({ channelId: "channel2" }));
		expect(await run("manage")).toContain(LINK_PICKER_ID);
	});

	it("explain how to start when nothing is connected", async () => {
		expect(await run("list")).toContain("/trello connect");
		expect(await run("manage")).toContain("/trello connect");
	});
});

describe("autocomplete", () => {
	const suggest = async (search: string) => {
		const respond = vi.fn();
		await command.autocomplete({
			options: { getFocused: () => search },
			respond,
		} as unknown as AutocompleteInteraction<"cached">);
		return respond.mock.lastCall?.[0];
	};

	it("suggests matching boards within Discord's name limit", async () => {
		expect(await suggest(" ROAD")).toEqual([{ name: "Roadmap", value: "board1" }]);
		expect((await suggest("😀"))[0].name.length).toBeLessThanOrEqual(100);
	});
});
