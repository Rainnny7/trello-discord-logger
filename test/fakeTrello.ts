/**
 * In-memory stand-in for TrelloClient.
 *
 * @author Braydon (Rainnny)
 */
import type { TrelloAction } from "../src/trello/actionTypes.js";
import type { TrelloCardSnapshot } from "../src/trello/trelloClient.js";

/** A board with one card, "card1", that tests change directly. */
export class FakeTrello {
	clockOffsetMs = 0;
	actions: TrelloAction[] = [];
	cardReads = 0;
	snapshotFails = false;
	card: TrelloCardSnapshot = {
		id: "card1",
		idList: "todo",
		idLabels: ["bug"],
		name: "Card",
		shortLink: "cArD",
		checklists: [{ id: "list1", name: "Steps", checkItems: [{ id: "item1", name: "one" }] }],
	};
	#nextId = 100;

	comment(text: string, cardId = "card1"): void {
		this.#add("commentCard", { card: { id: cardId, name: "Card" }, text });
	}

	rename(name: string): void {
		this.#add("updateBoard", { board: { id: "board1", name }, old: { name: "Roadmap" } });
	}

	#add(type: string, data: TrelloAction["data"]): void {
		this.actions.push({
			id: String(this.#nextId++),
			type,
			date: new Date().toISOString(),
			idMemberCreator: "member1",
			data: { board: { id: "board1" }, ...data },
		});
	}

	async getActions(_boardId: string, since: string): Promise<TrelloAction[]> {
		return this.actions.filter((action) =>
			since.includes("T") ? action.date > since : action.id > since,
		);
	}

	async getCards() {
		this.cardReads++;
		return [this.card, { id: "card2", idList: "done", idLabels: [] }];
	}

	async getCardSnapshots(): Promise<TrelloCardSnapshot[]> {
		if (this.snapshotFails) {
			throw new Error("unavailable");
		}
		return structuredClone([this.card]);
	}

	async getLists() {
		return [
			{ id: "todo", name: "To Do" },
			{ id: "done", name: "Done" },
		];
	}

	async getLabels() {
		return [
			{ id: "bug", name: "Bug", color: "red" },
			{ id: "new", name: "", color: "blue" },
		];
	}
}
