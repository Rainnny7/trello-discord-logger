/**
 * Friendly names, icons and colours for Trello changes.
 *
 * @author Braydon (Rainnny)
 */
import type { ChangeKind, EventCategory } from "../../trello/types.js";

/** How one category appears in the settings panel and in activity messages. */
export interface CategoryStyle {
	name: string;
	description: string;
	emoji: string;
	accentColor: number;
}

/** Display details for every category, keyed by the stored category id. */
export const CATEGORY_STYLES: Record<EventCategory, CategoryStyle> = {
	cards: {
		name: "Cards",
		description: "Created, edited, archived or deleted",
		emoji: "🗂️",
		accentColor: 0x4bce97,
	},
	moves: {
		name: "Card moves",
		description: "Moved between lists or boards",
		emoji: "➡️",
		accentColor: 0x579dff,
	},
	comments: {
		name: "Comments",
		description: "New comments on cards",
		emoji: "💬",
		accentColor: 0xf5cd47,
	},
	checklists: {
		name: "Checklists",
		description: "Checklists, their items, due dates and assignees",
		emoji: "☑️",
		accentColor: 0x6cc3e0,
	},
	labels: {
		name: "Labels",
		description: "Created, deleted, added to or removed from cards",
		emoji: "🏷️",
		accentColor: 0xe774bb,
	},
	members: {
		name: "Members",
		description: "People joining or leaving cards",
		emoji: "👥",
		accentColor: 0x9f8fef,
	},
	dates: {
		name: "Dates",
		description: "Start dates, due dates and completion",
		emoji: "📅",
		accentColor: 0xfea362,
	},
	attachments: {
		name: "Attachments",
		description: "Files and links on cards",
		emoji: "📎",
		accentColor: 0x94c748,
	},
	lists: {
		name: "Lists",
		description: "Lists created, renamed, moved or archived",
		emoji: "📋",
		accentColor: 0x8590a2,
	},
	board: {
		name: "Board",
		description: "Closed, renamed, people added or roles changed",
		emoji: "📌",
		accentColor: 0xf87168,
	},
};

/** Icons for changes that should stand out from the rest of their category. */
export const CHANGE_EMOJIS: Record<ChangeKind, string> = {
	created: "🆕",
	edited: "✏️",
	archived: "📦",
	restored: "♻️",
	deleted: "🗑️",
	completed: "✅",
	reopened: "🔲",
	skipped: "⏭️",
};

/** Trello blue, used when a message covers several categories and for the bot's own panels. */
export const NEUTRAL_ACCENT_COLOR = 0x0c66e4;
