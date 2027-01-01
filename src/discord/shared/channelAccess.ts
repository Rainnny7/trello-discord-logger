/**
 * Checks whether the bot can post in a channel.
 *
 * @author Braydon (Rainnny)
 */
import { ChannelType, type Guild, type GuildBasedChannel, PermissionFlagsBits } from "discord.js";
import { UserFacingError } from "./messages.js";

const PERMISSION_NAMES = {
	ViewChannel: "View Channel",
	SendMessages: "Send Messages",
};

/** Channel types a board can be logged to. */
export const LOG_CHANNEL_TYPES = [ChannelType.GuildText, ChannelType.GuildAnnouncement] as const;

/** The minimum permissions needed to post activity, also used for the invite URL. */
export const REQUIRED_PERMISSIONS = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages];

/** Returns the friendly names of the permissions the bot lacks in a channel. */
export function getMissingPermissions(channel: GuildBasedChannel): string[] {
	const permissions = channel.permissionsFor(channel.client.user);
	if (!permissions) {
		return [];
	}
	return Object.entries(PERMISSION_NAMES)
		.filter(([permission]) => !permissions.has(permission as keyof typeof PERMISSION_NAMES))
		.map(([, name]) => name);
}

/** Throws an error explaining what to fix unless the bot can log to a channel. */
export function requireLogChannel(guild: Guild, channelId: string): void {
	const channel = guild.channels.cache.get(channelId);
	if (!channel) {
		throw new UserFacingError(
			`I can't see <#${channelId}>. Give me **View Channel** and **Send Messages** there, or choose a text or announcement channel.`,
		);
	}
	if (!LOG_CHANNEL_TYPES.some((type) => type === channel.type)) {
		throw new UserFacingError("Choose a text or announcement channel.");
	}
	const missingPermissions = getMissingPermissions(channel);
	if (missingPermissions.length > 0) {
		throw new UserFacingError(
			`I can't post in <#${channelId}>. Give me **${missingPermissions.join("** and **")}** there, then try again.`,
		);
	}
}
