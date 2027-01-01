/**
 * Tests which channels can be logged to.
 *
 * @author Braydon (Rainnny)
 */
import { ChannelType, PermissionFlagsBits } from "discord.js";
import { describe, expect, it } from "vitest";
import { requireLogChannel } from "../../src/discord/shared/channelAccess.js";
import { createGuild } from "./fixtures.js";

const guild = createGuild("guild1", {
	text: {},
	news: { type: ChannelType.GuildAnnouncement },
	voice: { type: ChannelType.GuildVoice },
	silent: { permissions: [PermissionFlagsBits.ViewChannel] },
	hidden: { permissions: [] },
});

describe("requireLogChannel", () => {
	it.each(["text", "news"])("accepts a %s channel", (channelId) => {
		expect(() => requireLogChannel(guild, channelId)).not.toThrow();
	});

	it.each([
		["missing", "I can't see <#missing>"],
		["voice", "Choose a text or announcement channel"],
		["silent", "Give me **Send Messages** there"],
		["hidden", "Give me **View Channel** and **Send Messages** there"],
	])("explains what is wrong with a %s channel", (channelId, message) => {
		expect(() => requireLogChannel(guild, channelId)).toThrow(message);
	});
});
