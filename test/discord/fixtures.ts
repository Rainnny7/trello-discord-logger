/**
 * Sample data for the Discord tests.
 *
 * @author Braydon (Rainnny)
 */
import { ChannelType, type Guild, PermissionFlagsBits, PermissionsBitField } from "discord.js";
import type { BoardLink } from "../../src/storage/types.js";
import { type BoardEvent, EVENT_CATEGORIES } from "../../src/trello/types.js";

/** Builds an event, with any fields overridden. */
export function createEvent(overrides: Partial<BoardEvent> = {}): BoardEvent {
	return {
		id: "event1",
		category: "moves",
		kind: null,
		list: null,
		board: { id: "board1", name: "Roadmap", url: "https://trello.com/b/abc" },
		card: { id: "card1", name: "Fix login", url: "https://trello.com/c/xyz" },
		actor: { id: "member1", name: "Alice" },
		summary: "moved from **To Do** to **Done**",
		items: [],
		detail: null,
		occurredAt: "2027-01-01T00:00:00.000Z",
		listIds: [],
		labelIds: [],
		...overrides,
	};
}

/** Builds a link, with any fields overridden. */
export function createLink(overrides: Partial<BoardLink> = {}): BoardLink {
	return {
		id: 7,
		guildId: "guild1",
		channelId: "channel1",
		boardId: "board1",
		boardName: "Roadmap",
		paused: false,
		categories: [...EVENT_CATEGORIES],
		listIds: [],
		labelIds: [],
		...overrides,
	};
}

/** Builds a server whose channels each have a type and the bot's permissions there. */
export function createGuild(
	id: string,
	channels: Record<string, { type?: ChannelType; permissions?: bigint[] }>,
): Guild {
	const cache = new Map(
		Object.entries(channels).map(([channelId, { type, permissions }]) => {
			const granted = permissions ?? [
				PermissionFlagsBits.ViewChannel,
				PermissionFlagsBits.SendMessages,
			];
			const channel = {
				id: channelId,
				name: channelId,
				type: type ?? ChannelType.GuildText,
				client: { user: {} },
				permissionsFor: () => new PermissionsBitField(granted),
			};
			return [channelId, channel];
		}),
	);
	return { id, channels: { cache } } as unknown as Guild;
}

/** Collects the text and counts the components of a built message. */
export function inspectComponents(component: unknown): { text: string; count: number } {
	const serialised = JSON.stringify(component);
	const parsed: unknown[] = [JSON.parse(serialised)];
	let text = "";
	let count = 0;
	while (parsed.length > 0) {
		const current = parsed.pop() as Record<string, unknown>;
		count++;
		if (typeof current.content === "string") {
			text += current.content;
		}
		if (Array.isArray(current.components)) {
			parsed.push(...current.components);
		}
		if (current.accessory) {
			parsed.push(current.accessory);
		}
	}
	return { text, count };
}
