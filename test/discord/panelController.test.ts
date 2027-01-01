/**
 * Tests what people can do in the panels, and that servers cannot reach each other's links.
 *
 * @author Braydon (Rainnny)
 */
import type { DatabaseSync } from "node:sqlite";
import { ComponentType, type Guild } from "discord.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ActivityPublisher } from "../../src/discord/activity/activityPublisher.js";
import { buildPanelId, LINK_PICKER_ID, type PanelAction } from "../../src/discord/panel/customId.js";
import { PanelController, type PanelInteraction } from "../../src/discord/panel/panelController.js";
import { openDatabase } from "../../src/storage/database.js";
import { HealthRepository } from "../../src/storage/healthRepository.js";
import { LinkRepository } from "../../src/storage/linkRepository.js";
import type { BoardLink } from "../../src/storage/types.js";
import { createGuild, createLink, inspectComponents } from "./fixtures.js";

const guild = createGuild("guild1", { channel1: {}, channel2: {}, blocked: { permissions: [] } });
const otherGuild = createGuild("guild2", { channel3: {} });
const trello = {
	getBoards: vi.fn(async () => []),
	getLists: vi.fn(async () => [{ id: "todo", name: "To Do" }]),
	getLabels: vi.fn(async () => []),
};
const deliver = vi.fn(async () => ({ result: "sent", failure: null }));
let database: DatabaseSync;
let links: LinkRepository;
let link: BoardLink;
let controller: PanelController;

beforeEach(() => {
	database = openDatabase(":memory:");
	links = new LinkRepository(database);
	link = links.create(createLink()) as BoardLink;
	deliver.mockClear();
	controller = new PanelController(links, new HealthRepository(database), trello, {
		deliver,
	} as unknown as ActivityPublisher);
});

afterEach(() => database.close());

/** Uses a component and returns the panel that replaces the old one, as JSON. */
async function use(customId: string, values: string[] | null = null, from: Guild = guild): Promise<string> {
	const editReply = vi.fn();
	const isMove = customId.includes("move-to");
	await controller.handle({
		id: "interaction1",
		guild: from,
		customId,
		values,
		component: { type: ComponentType.StringSelect, options: [{ value: "todo" }] },
		user: { id: "user1" },
		member: { displayName: "Sam" },
		isStringSelectMenu: () => values !== null && !isMove,
		isChannelSelectMenu: () => values !== null && isMove,
		deferUpdate: vi.fn(),
		editReply,
	} as unknown as PanelInteraction);
	return JSON.stringify(editReply.mock.lastCall?.[0]);
}

const panelId = (action: PanelAction) => buildPanelId(action, link.id, { lists: 0, labels: 0 });
const getLink = () => links.get("guild1", link.id);

describe("PanelController", () => {
	it("saves filters and pausing", async () => {
		await use(panelId("categories"), ["comments"]);
		await use(panelId("lists"), ["todo"]);
		expect(await use(panelId("pause"))).toContain("⏸️ Paused");
		expect(getLink()).toMatchObject({ categories: ["comments"], listIds: ["todo"], paused: true });
	});

	it("disconnects only once confirmed", async () => {
		await use(panelId("disconnect"));
		expect(getLink()).not.toBeNull();
		await use(panelId("disconnect-confirm"));
		expect(getLink()).toBeNull();
	});

	it("goes back to the server's own links", async () => {
		links.create(createLink({ guildId: "guild2", channelId: "channel3", boardName: "Secret" }));
		const panel = await use(panelId("show"));
		const backId = /"custom_id":"(trello:pick-page:[^"]+)"/.exec(panel)?.[1] ?? "";
		const picker = await use(backId);
		expect(picker).toContain(LINK_PICKER_ID);
		expect(picker).toContain("Roadmap");
		expect(picker).not.toContain("Secret");
	});

	it("shows recorded problems", async () => {
		new HealthRepository(database).recordReadProblem("board1", "Trello could not be reached", 5_000);
		const panel = await use(panelId("show"));
		expect(panel).toContain("Trello could not be reached · since <t:5:f>");
		expect(panel).not.toContain("🟢");
	});
});

describe("moving a link", () => {
	it("asks for a channel, then moves with the settings kept", async () => {
		links.update("guild1", link.id, { listIds: ["todo"] });
		expect(await use(panelId("move"))).toContain(panelId("move-to"));
		expect(await use(panelId("move-to"), ["channel2"])).toContain("Moved");
		expect(getLink()).toMatchObject({ channelId: "channel2", listIds: ["todo"] });
	});

	it("refuses channels the bot cannot post in, or that are in another server", async () => {
		await expect(use(panelId("move-to"), ["blocked"])).rejects.toThrow("I can't post in <#blocked>");
		await expect(use(panelId("move-to"), ["channel3"])).rejects.toThrow("I can't see <#channel3>");
		expect(getLink()?.channelId).toBe("channel1");
	});

	it("changes nothing if the board is already logged there", async () => {
		links.create(createLink({ channelId: "channel2" }));
		expect(await use(panelId("move-to"), ["channel2"])).toContain("Not moved");
		expect(getLink()?.channelId).toBe("channel1");
	});
});

describe("another server's link", () => {
	it.each<[PanelAction, string[] | null]>([
		["show", null],
		["categories", ["comments"]],
		["lists", ["todo"]],
		["labels", []],
		["clear-missing", null],
		["pause", null],
		["resume", null],
		["test", null],
		["move", null],
		["move-to", ["channel3"]],
		["disconnect", null],
		["disconnect-confirm", null],
	])("cannot be reached with %s", async (action, values) => {
		const before = getLink();
		const response = await use(panelId(action), values, otherGuild);
		expect(response).toContain("no longer exists");
		expect(response).not.toContain("Roadmap");
		expect(getLink()).toEqual(before);
		expect(deliver).not.toHaveBeenCalled();
	});

	it("cannot be opened from the picker", async () => {
		const response = await use(LINK_PICKER_ID, [String(link.id)], otherGuild);
		expect(inspectComponents(JSON.parse(response)).text).toContain("no longer exists");
	});
});
