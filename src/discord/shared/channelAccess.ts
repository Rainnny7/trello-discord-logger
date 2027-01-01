/**
 * Checks whether the bot can post in a channel, and describes a link's status.
 *
 * @author Braydon (Rainnny)
 */
import { type Guild, type GuildBasedChannel, PermissionFlagsBits } from "discord.js";
import type { BoardLink } from "../../storage/types.js";

const PERMISSION_NAMES = {
	ViewChannel: "View Channel",
	SendMessages: "Send Messages",
};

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

/** Describes in plain text whether a link is posting, paused or blocked. */
export function describeStatus(guild: Guild, link: BoardLink): string {
	const channel = guild.channels.cache.get(link.channelId);
	const missingPermissions = channel ? getMissingPermissions(channel) : [];
	if (!channel) {
		return "⚠️ I can't find this channel";
	}
	if (missingPermissions.length > 0) {
		return `⚠️ Can't post, missing ${missingPermissions.join(" and ")}`;
	}
	return link.paused ? "⏸️ Paused" : "🟢 Active";
}
