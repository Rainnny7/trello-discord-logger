/**
 * Tests who may use the bot, and where.
 *
 * @author Braydon (Rainnny)
 */
import { type Interaction, PermissionFlagsBits, PermissionsBitField } from "discord.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TrelloCommand } from "../../src/discord/command/trelloCommand.js";
import { InteractionRouter } from "../../src/discord/interactionRouter.js";
import type { PanelController } from "../../src/discord/panel/panelController.js";
import { ServerAllowlist } from "../../src/discord/shared/serverAllowlist.js";
import { inspectComponents } from "./fixtures.js";

const KINDS = ["autocomplete", "command", "button", "stringSelect", "channelSelect"] as const;
type Kind = (typeof KINDS)[number];

const execute = vi.fn();
const autocomplete = vi.fn();
const handlePanel = vi.fn();
const reply = vi.fn();
const respond = vi.fn();
const router = new InteractionRouter(
	{ execute, autocomplete } as unknown as TrelloCommand,
	{ handle: handlePanel } as unknown as PanelController,
	new ServerAllowlist(["guild1"]),
);

beforeEach(() => {
	for (const mock of [execute, autocomplete, handlePanel, reply, respond]) {
		mock.mockReset();
	}
});

const handle = (
	kind: Kind,
	{ guildId = "guild1", permission = PermissionFlagsBits.ManageGuild, isInGuild = true } = {},
) =>
	router.handle({
		guildId,
		commandName: "trello",
		memberPermissions: new PermissionsBitField(permission),
		inCachedGuild: () => isInGuild,
		isAutocomplete: () => kind === "autocomplete",
		isChatInputCommand: () => kind === "command",
		isButton: () => kind === "button",
		isStringSelectMenu: () => kind === "stringSelect",
		isChannelSelectMenu: () => kind === "channelSelect",
		isRepliable: () => kind !== "autocomplete",
		reply,
		respond,
	} as unknown as Interaction);

const countHandled = () => [execute, autocomplete, handlePanel].flatMap((mock) => mock.mock.calls).length;

describe("InteractionRouter", () => {
	it.each(KINDS)("passes on a permitted %s", async (kind) => {
		await handle(kind);
		expect(countHandled()).toBe(1);
		expect(reply).not.toHaveBeenCalled();
	});

	it.each(
		KINDS.flatMap(
			(kind) =>
				[
					[
						kind,
						"without Manage Server",
						{ permission: PermissionFlagsBits.ManageMessages },
						"Manage Server",
					],
					[kind, "from a server that is not allowed", { guildId: "guild2" }, "hasn't allowed me"],
					[kind, "from a server without the bot", { isInGuild: false }, "invite link"],
				] as const,
		),
	)("refuses a %s %s", async (kind, _description, overrides, message) => {
		await handle(kind, overrides);
		expect(countHandled()).toBe(0);
		if (kind === "autocomplete") {
			expect(respond).toHaveBeenCalledWith([]);
		} else {
			expect(inspectComponents(reply.mock.lastCall?.[0]).text).toContain(message);
		}
	});
});
