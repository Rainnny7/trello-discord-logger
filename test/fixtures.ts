/**
 * Shared test data.
 *
 * @author Braydon (Rainnny)
 */
import type { BoardEvent } from "../src/trello/types.js";

/** A comment event on card1, with anything overridden. */
export function boardEvent(id: string, overrides: Partial<BoardEvent> = {}): BoardEvent {
	return {
		id,
		category: "comments",
		kind: null,
		list: null,
		board: { id: "board1", name: "Roadmap", url: "https://trello.com/b/board1" },
		card: { id: "card1", name: "Card", url: null },
		actor: { id: "member1", name: "Sam" },
		summary: "commented",
		items: [],
		detail: null,
		occurredAt: new Date().toISOString(),
		listIds: [],
		labelIds: [],
		...overrides,
	};
}
