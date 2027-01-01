/**
 * In-memory stand-in for TrelloClient.
 *
 * @author Braydon (Rainnny)
 */
import type { TrelloAction } from "../src/trello/actionTypes.js";
import {
	type TrelloCardPlacement,
	type TrelloCardSnapshot,
	TrelloError,
} from "../src/trello/trelloClient.js";
import type { TrelloLabel } from "../src/trello/types.js";

/** A board with one card, "card1", that tests change directly. */
export class FakeTrello {
	clockOffsetMs = 0;
	actions: TrelloAction[] = [];
	cardReads = 0;
	actionReads = 0;
	snapshotFails = false;
	/** Status that reading actions fails with, if any. */
	failure: number | null = null;
	cardVisible = true;
	hiddenCards: TrelloCardPlacement[] = [{ id: "card2", idList: "done", idLabels: [] }];
	labels: TrelloLabel[] = [
		{ id: "bug", name: "Bug", color: "red" },
		{ id: "new", name: "", color: "blue" },
	];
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

	deleteCard(cardId = "card1"): void {
		this.#add("deleteCard", { card: { id: cardId, idShort: 1 }, list: { id: "todo", name: "To Do" } });
	}

	moveCardAway(cardId = "card1"): void {
		this.#add("moveCardFromBoard", { card: { id: cardId, name: "Card" }, boardTarget: { id: "board2" } });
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
		this.actionReads++;
		if (this.failure !== null) {
			throw new TrelloError(this.failure, `Trello returned ${this.failure}`);
		}
		return this.actions.filter((action) =>
			since.includes("T") ? action.date > since : action.id > since,
		);
	}

	async getActionsBetween(boardId: string, since: string, before: string) {
		const actions = await this.getActions(boardId, since);
		return { actions: actions.filter((action) => action.date < before), isComplete: true };
	}

	async getCards() {
		this.cardReads++;
		return [...(this.cardVisible ? [this.card] : []), ...this.hiddenCards];
	}

	async getCardSnapshots(): Promise<TrelloCardSnapshot[]> {
		if (this.snapshotFails) {
			throw new Error("unavailable");
		}
		return structuredClone(this.cardVisible ? [this.card] : []);
	}

	async getLists() {
		return [
			{ id: "todo", name: "To Do" },
			{ id: "done", name: "Done" },
		];
	}

	async getCurrentLabels() {
		return structuredClone(this.labels);
	}

	async getMembers() {
		return [
			{ id: "member1", name: "Sam" },
			{ id: "member2", name: "Alex" },
		];
	}
}
