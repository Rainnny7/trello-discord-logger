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
	/** Deletes the link and its queued events. Returns whether it existed. */
	remove(guildId: string, id: number): boolean;
	removeByGuild(guildId: string): void;
	removeByChannel(channelId: string): void;
}
