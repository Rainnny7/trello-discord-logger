/**
 * Types and contract for stored board-to-channel links.
 *
 * @author Braydon (Rainnny)
 */
import type { EventCategory } from "../trello/types.js";

/** What a link posts. An empty list or label filter means "everything". */
export interface LinkFilters {
	categories: EventCategory[];
	listIds: string[];
	labelIds: string[];
}

/** A connection that logs one Trello board to one Discord channel. */
export interface BoardLink extends LinkFilters {
	id: number;
	guildId: string;
	channelId: string;
	boardId: string;
	boardName: string;
	paused: boolean;
}

/**
 * Result of moving a link to another channel.
 * - moved: the link now posts there.
 * - conflict: another link already logs that board there, and is returned. Nothing was changed.
 * - missing: the link no longer exists.
 */
export type MoveResult =
	{ result: "moved"; link: BoardLink } | { result: "conflict"; link: BoardLink } | { result: "missing" };

/** Link operations the Discord commands need. Scoped by guild so one server can never touch another's links. */
export interface LinkStore {
	/** Creates a link with every category enabled, or returns null if that board and channel are already linked. */
	create(link: Pick<BoardLink, "guildId" | "channelId" | "boardId" | "boardName">): BoardLink | null;
	get(guildId: string, id: number): BoardLink | null;
	listByGuild(guildId: string): BoardLink[];
	/** Returns the updated link, or null if it no longer exists. */
	update(
		guildId: string,
		id: number,
		changes: Partial<LinkFilters & { paused: boolean }>,
	): BoardLink | null;
	/**
	 * Moves a link to another channel of the same server, which the caller must have checked. It keeps its
	 * filters, and changes still waiting are posted in the new channel.
	 */
	move(guildId: string, id: number, channelId: string): MoveResult;
	/** Deletes the link and its queued events. Returns whether it existed. */
	remove(guildId: string, id: number): boolean;
	removeByGuild(guildId: string): void;
	removeByChannel(channelId: string): void;
}

/** Something that currently stops a link from working, in plain words and without secrets. */
export interface LinkProblem {
	message: string;
	/** Local time it began, in milliseconds. */
	since: number;
}

/** How well a link is working. */
export interface LinkHealth {
	/** Local time of the board's last successful check, in milliseconds. Null if paused or not checked yet. */
	lastCheckedAt: number | null;
	/** Why the board, or part of it, cannot be read from Trello. */
	readProblem: LinkProblem | null;
	/** Why the channel cannot be posted to. */
	deliveryProblem: LinkProblem | null;
	/** Changes waiting to be posted. */
	queuedCount: number;
}

/** Health lookups the Discord commands need. Scoped by guild, like LinkStore. */
export interface HealthStore {
	get(guildId: string, linkId: number): LinkHealth | null;
	/** Health of every link in a server, by link id. */
	listByGuild(guildId: string): Map<number, LinkHealth>;
}
