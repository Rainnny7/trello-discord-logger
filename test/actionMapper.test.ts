/**
 * Tests mapping raw Trello actions to board events.
 *
 * @author Braydon (Rainnny)
 */
import { describe, expect, it } from "vitest";
import { mapAction } from "../src/trello/actionMapper.js";
import type { TrelloAction } from "../src/trello/actionTypes.js";

function action(type: string, data: TrelloAction["data"]): TrelloAction {
	return {
		id: "65f000000000000000000001",
		type,
		date: "2026-12-31T12:00:00.000Z",
		idMemberCreator: "member1",
		memberCreator: { id: "member1", fullName: "Sam", avatarUrl: "https://trello-members.example/abc" },
		data: { board: { id: "board1", name: "Roadmap", shortLink: "bOaRd" }, ...data },
	};
}

const card = { id: "card1", name: "Fix *login*", shortLink: "cArD", idShort: 7 };

describe("mapAction", () => {
	it("maps a move between lists", () => {
		const event = mapAction(
			action("updateCard", {
				card: { ...card, idList: "done" },
				old: { idList: "todo" },
				listBefore: { id: "todo", name: "To Do" },
				listAfter: { id: "done", name: "Done" },
			}),
		);
		expect(event).toMatchObject({
			category: "moves",
			summary: "moved the card from **To Do** to **Done**",
			listIds: ["todo", "done"],
			card: { url: "https://trello.com/c/cArD" },
			actor: { name: "Sam", avatarUrl: "https://trello-members.example/abc/50.png" },
		});
	});

	it("escapes markdown and neutralises mentions in names", () => {
		const event = mapAction(
			action("addChecklistToCard", { card, checklist: { name: "@everyone **x** <@1>\n[a](b)" } }),
		);
		expect(event?.summary).toBe(
			"added the checklist **@\u200beveryone \\*\\*x\\*\\* \\<@\u200b1\\> \\[a\\]\\(b\\)**",
		);
	});

	it("renders due dates as Discord timestamps", () => {
		const event = mapAction(
			action("updateCard", { card: { ...card, due: "2027-01-05T00:00:00.000Z" }, old: { due: null } }),
		);
		expect(event).toMatchObject({ category: "dates", summary: "set the due date to <t:1799107200:f>" });
	});

	it("keeps comment text raw and copes with a missing member", () => {
		const raw = action("commentCard", {
			card,
			text: "see **this**",
			list: { id: "todo", name: "To Do" },
		});
		delete raw.memberCreator;
		expect(mapAction(raw)).toMatchObject({
			detail: "see **this**",
			actor: { id: "member1", name: "Someone", avatarUrl: null },
		});
	});

	it("names deleted cards by number and gives them no link", () => {
		const event = mapAction(
			action("deleteCard", { card: { id: "card1", idShort: 7 }, list: { id: "todo", name: "To Do" } }),
		);
		expect(event?.card).toEqual({ id: "card1", name: "Card #7", url: null });
	});

	it("recognises a member adding themselves", () => {
		const event = mapAction(action("addMemberToCard", { card, idMember: "member1" }));
		expect(event?.summary).toBe("joined the card");
	});

	it("copes with a target board that has no name", () => {
		const event = mapAction(action("moveCardFromBoard", { card, boardTarget: { id: "board2" } }));
		expect(event?.summary).toBe("moved the card to another board");
	});

	it("ignores noise", () => {
		expect(mapAction(action("updateCard", { card, old: { pos: 1 } }))).toBeNull();
		expect(mapAction(action("updateList", { list: { id: "todo" }, old: { pos: 1 } }))).toBeNull();
		expect(mapAction(action("voteOnCard", { card }))).toBeNull();
	});
});
