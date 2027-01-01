/**
 * Describes how well a link is working, from its channel's permissions and its recorded health.
 *
 * @author Braydon (Rainnny)
 */
import { type Guild, TimestampStyles, time } from "discord.js";
import type { BoardLink, LinkHealth } from "../../storage/types.js";
import { getMissingPermissions } from "./channelAccess.js";
import { formatName } from "./markdown.js";

/** A problem to show. The start is null if it has only just been noticed. */
interface ShownProblem {
	message: string;
	since: number | null;
}

/** Names a link's status on one line of plain text, for places without markdown such as select menus. */
export function summariseStatus(guild: Guild, link: BoardLink, health: LinkHealth | null): string {
	const [problem] = findProblems(guild, link, health);
	return problem ? `⚠️ ${problem.message}` : describeActivity(link);
}

/** Describes a link's problems or activity in markdown, with its last check and waiting changes. */
export function describeStatus(guild: Guild, link: BoardLink, health: LinkHealth | null): string {
	const lines = findProblems(guild, link, health).map(({ message, since }) => {
		const start = since === null ? "" : ` · since ${formatTime(since, TimestampStyles.ShortDateTime)}`;
		return `⚠️ ${formatName(message, 200)}${start}`;
	});
	if (lines.length === 0 || link.paused) {
		lines.push(describeActivity(link));
	}
	// Nothing is checked or queued for a paused link, though another link may share its board.
	if (!link.paused) {
		const lastCheck = health?.lastCheckedAt
			? `Last successful check ${formatTime(health.lastCheckedAt, TimestampStyles.RelativeTime)}`
			: "No successful check yet";
		lines.push(`-# ${lastCheck} · ${describeQueue(health?.queuedCount ?? 0)}`);
	}
	return lines.join("\n");
}

function findProblems(guild: Guild, link: BoardLink, health: LinkHealth | null): ShownProblem[] {
	const problems: ShownProblem[] = [];
	const deliveryProblem = health?.deliveryProblem ?? null;
	// Checked live, because a failed post is only recorded once there has been something to post.
	const channelProblem = findChannelProblem(guild, link.channelId);
	if (channelProblem) {
		problems.push({ message: channelProblem, since: deliveryProblem?.since ?? null });
	} else if (deliveryProblem) {
		problems.push(deliveryProblem);
	}
	if (health?.readProblem && !link.paused) {
		problems.push(health.readProblem);
	}
	return problems;
}

function findChannelProblem(guild: Guild, channelId: string): string | null {
	const channel = guild.channels.cache.get(channelId);
	if (!channel) {
		return "I can't find this channel";
	}
	const missingPermissions = getMissingPermissions(channel);
	return missingPermissions.length > 0 ? `Can't post, missing ${missingPermissions.join(" and ")}` : null;
}

function describeActivity(link: BoardLink): string {
	return link.paused ? "⏸️ Paused" : "🟢 Active";
}

function describeQueue(queuedCount: number): string {
	if (queuedCount === 0) {
		return "nothing waiting to post";
	}
	return `${queuedCount} change${queuedCount === 1 ? "" : "s"} waiting to post`;
}

function formatTime(milliseconds: number, style: "f" | "R"): string {
	return time(Math.floor(milliseconds / 1000), style);
}
