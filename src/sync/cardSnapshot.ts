/**
 * Finds label and check item changes, which Trello leaves out of board actions, by comparing snapshots.
 *
 * @author Braydon (Rainnny)
 */
import { randomUUID } from "node:crypto";
import type {
	BoardSnapshot,
	CardSnapshot,
	CheckItemSnapshot,
	SnapshotRepository,
} from "../storage/snapshotRepository.js";
import { escapeMarkdown, formatTimestamp } from "../trello/markdown.js";
import {
	MAXIMUM_LABELS,
	type TrelloCardSnapshot,
	type TrelloCheckItem,
	type TrelloClient,
} from "../trello/trelloClient.js";
import type { BoardEvent, ChangeKind, EventCategory } from "../trello/types.js";

/** What a board's links need a snapshot for, beyond the visible cards. Each costs Trello requests. */
export interface SnapshotNeeds {
	/** Labels created on or deleted from the board. */
	boardLabels: boolean;
	/** Labels of cards that are not visible, kept for when they are deleted. */
	hiddenCardLabels: boolean;
}

/** One look at a board's cards and what differs from the stored snapshot. */
export interface CardChanges {
	cards: TrelloCardSnapshot[];
	snapshot: BoardSnapshot;
	events: BoardEvent[];
	/**
	 * Local time of the read the changes are measured from. Links that started after it must not get them,
	 * because the change may be older than the link.
	 */
	baselineAt: number;
	readAt: number;
}

type LabelNames = NonNullable<BoardSnapshot["labels"]>;

function toCheckItem({ name, due, idMember }: TrelloCheckItem): CheckItemSnapshot {
	return { name, due, idMember };
}

function toCardSnapshot(card: TrelloCardSnapshot): CardSnapshot {
	return {
		labelIds: card.idLabels,
		checklists: Object.fromEntries(
			card.checklists.map((checklist) => [
				checklist.id,
				Object.fromEntries(checklist.checkItems.map((item) => [item.id, toCheckItem(item)])),
			]),
		),
	};
}

function bold(name: string, fallback: string): string {
	const escaped = escapeMarkdown(name);
	return escaped ? `**${escaped}**` : fallback;
}

function labelName(label: LabelNames[string] | undefined): string {
	return bold(label?.name || label?.color || "", "(unnamed)");
}

/** One difference, worded without an author because Trello does not say who made it. */
interface SnapshotChange {
	category: EventCategory;
	kind?: ChangeKind;
	summary: string;
	items?: string[];
	/** A label the change is about that the card may no longer have. */
	labelId?: string;
}

function describeBoardLabels(before: LabelNames, now: LabelNames): SnapshotChange[] {
	const created = Object.entries(now).filter(([id]) => !before[id]);
	const deleted = Object.entries(before).filter(([id]) => !now[id]);
	return [
		...created.map(([id, label]) => ({
			category: "labels" as const,
			kind: "created" as const,
			summary: `Label ${labelName(label)} created`,
			labelId: id,
		})),
		...deleted.map(([id, label]) => ({
			category: "labels" as const,
			kind: "deleted" as const,
			summary: `Label ${labelName(label)} deleted`,
			labelId: id,
		})),
	];
}

/** Compares a card's labels. Labels deleted from the whole board are left out, as they are reported once. */
function describeCardLabels(
	before: string[],
	now: string[],
	labels: LabelNames,
	areLabelsComplete: boolean,
): SnapshotChange[] {
	const exists = (id: string) => labels[id] !== undefined || !areLabelsComplete;
	const added = now.filter((id) => !before.includes(id) && exists(id));
	const removed = before.filter((id) => !now.includes(id) && exists(id));
	return [
		...added.map((id) => ({
			category: "labels" as const,
			summary: `Label ${labelName(labels[id])} added`,
			labelId: id,
		})),
		...removed.map((id) => ({
			category: "labels" as const,
			summary: `Label ${labelName(labels[id])} removed`,
			labelId: id,
		})),
	];
}

function describeCheckItem(
	before: CheckItemSnapshot,
	item: TrelloCheckItem,
	checklist: string,
	memberNames: Map<string, string>,
): string[] {
	const changes: string[] = [];
	const name = bold(item.name, "(unnamed)");
	const member = (id: string) => bold(memberNames.get(id) ?? "", "a member");
	if (before.name !== item.name) {
		changes.push(`Item ${bold(before.name, "(unnamed)")} renamed to ${name} in ${checklist}`);
	}
	// Values that were not known before are not changes.
	if (before.due !== undefined && item.due !== undefined && before.due !== item.due) {
		changes.push(
			item.due
				? `Due date of ${name} in ${checklist} ${before.due ? "changed" : "set"} to ${formatTimestamp(item.due)}`
				: `Due date of ${name} in ${checklist} removed`,
		);
	}
	if (hasNewAssignee(before, item)) {
		if (!item.idMember) {
			changes.push(`Item ${name} in ${checklist} unassigned from ${member(before.idMember ?? "")}`);
		} else if (before.idMember) {
			changes.push(
				`Item ${name} in ${checklist} reassigned from ${member(before.idMember)} to ${member(item.idMember)}`,
			);
		} else {
			changes.push(`Item ${name} in ${checklist} assigned to ${member(item.idMember)}`);
		}
	}
	return changes;
}

function hasNewAssignee(before: CheckItemSnapshot | undefined, item: TrelloCheckItem): boolean {
	return before?.idMember !== undefined && item.idMember !== undefined && before.idMember !== item.idMember;
}

function describeChecklists(
	previous: CardSnapshot,
	card: TrelloCardSnapshot,
	memberNames: Map<string, string>,
): SnapshotChange[] {
	const changes: SnapshotChange[] = [];
	// Only checklists that still exist are compared: removing a whole one already arrives as an action.
	for (const checklist of card.checklists) {
		const before = previous.checklists[checklist.id] ?? {};
		const name = bold(checklist.name, "a checklist");
		const added = checklist.checkItems.filter((item) => before[item.id] === undefined);
		if (added.length > 0) {
			const items = added.map((item) => item.name);
			changes.push({ category: "checklists", summary: `Added to ${name}`, items });
		}
		for (const item of checklist.checkItems) {
			const oldItem = before[item.id];
			if (oldItem) {
				for (const summary of describeCheckItem(oldItem, item, name, memberNames)) {
					changes.push({ category: "checklists", kind: "edited", summary });
				}
			}
		}
		const currentIds = new Set(checklist.checkItems.map((item) => item.id));
		const removed = Object.entries(before).filter(([id]) => !currentIds.has(id));
		if (removed.length > 0) {
			const items = removed.map(([, item]) => item.name);
			changes.push({ category: "checklists", summary: `Removed from ${name}`, items });
		}
	}
	return changes;
}

/** Reads a board's cards and reports what changed since the stored snapshot. Saving is left to the caller. */
export class CardSnapshotWatcher {
	readonly #trello: TrelloClient;
	readonly #snapshots: SnapshotRepository;

	constructor(trello: TrelloClient, snapshots: SnapshotRepository) {
		this.#trello = trello;
		this.#snapshots = snapshots;
	}

	async read(boardId: string, boardName: string, needs: SnapshotNeeds): Promise<CardChanges> {
		const readAt = Date.now();
		const cards = await this.#trello.getCardSnapshots(boardId);
		const stored = this.#snapshots.get(boardId);
		const previous = stored?.snapshot ?? null;
		const compared = cards.flatMap((card) => {
			// A card not seen last time is new, unarchived or moved in, which its own action reports.
			const before = previous?.cards[card.id];
			return before ? [{ card, before }] : [];
		});

		const haveCardLabelsChanged = compared.some(
			({ card, before }) => card.idLabels.toSorted().join() !== before.labelIds.toSorted().join(),
		);
		// Read after the cards, so a label missing here but seen on a card has been deleted since.
		const labelList =
			needs.boardLabels || haveCardLabelsChanged ? await this.#trello.getCurrentLabels(boardId) : [];
		const areLabelsComplete = labelList.length < MAXIMUM_LABELS;
		const labels = Object.fromEntries(labelList.map(({ id, name, color }) => [id, { name, color }]));
		const boardLabels = needs.boardLabels && areLabelsComplete ? labels : null;
		const memberNames = await this.#readMemberNames(boardId, compared);

		const occurredAt = new Date(readAt + this.#trello.clockOffsetMs).toISOString();
		const toEvent = (change: SnapshotChange, card: TrelloCardSnapshot | null): BoardEvent => ({
			id: `snapshot-${randomUUID()}`,
			category: change.category,
			kind: change.kind ?? null,
			board: { id: boardId, name: boardName, url: `https://trello.com/b/${boardId}` },
			card: card && { id: card.id, name: card.name, url: `https://trello.com/c/${card.shortLink}` },
			// Only the list's id is known here. The poller fills in the list.
			list: null,
			actor: null,
			summary: change.summary,
			items: change.items ?? [],
			detail: null,
			occurredAt,
			listIds: card ? [card.idList] : [],
			labelIds: [...new Set([...(card?.idLabels ?? []), ...(change.labelId ? [change.labelId] : [])])],
		});
		const labelEvents =
			previous?.labels && boardLabels
				? describeBoardLabels(previous.labels, boardLabels).map((change) => toEvent(change, null))
				: [];
		const cardEvents = compared.flatMap(({ card, before }) =>
			[
				...describeCardLabels(before.labelIds, card.idLabels, labels, areLabelsComplete),
				...describeChecklists(before, card, memberNames),
			].map((change) => toEvent(change, card)),
		);

		return {
			cards,
			snapshot: {
				cards: Object.fromEntries(cards.map((card) => [card.id, toCardSnapshot(card)])),
				labels: boardLabels,
				hiddenCardLabels: needs.hiddenCardLabels
					? await this.#findHiddenLabels(boardId, previous, cards)
					: null,
			},
			events: [...labelEvents, ...cardEvents],
			baselineAt: stored?.readAt ?? Number.POSITIVE_INFINITY,
			readAt,
		};
	}

	/** Stores what was read. Call inside the transaction that queues its events. */
	save(boardId: string, { snapshot, readAt }: CardChanges): void {
		this.#snapshots.set(boardId, { snapshot, readAt });
	}

	async #readMemberNames(
		boardId: string,
		compared: { card: TrelloCardSnapshot; before: CardSnapshot }[],
	): Promise<Map<string, string>> {
		const isNeeded = compared.some(({ card, before }) =>
			card.checklists.some((checklist) =>
				checklist.checkItems.some((item) =>
					hasNewAssignee(before.checklists[checklist.id]?.[item.id], item),
				),
			),
		);
		const members = isNeeded ? await this.#trello.getMembers(boardId) : [];
		return new Map(members.map((member) => [member.id, member.name]));
	}

	/** Labels of cards that are not visible: known from when they still were, or read from Trello once. */
	async #findHiddenLabels(
		boardId: string,
		previous: BoardSnapshot | null,
		visible: TrelloCardSnapshot[],
	): Promise<Record<string, string[]>> {
		const candidates: [string, string[]][] = previous?.hiddenCardLabels
			? [
					...Object.entries(previous.hiddenCardLabels),
					...Object.entries(previous.cards).map(([id, card]): [string, string[]] => [
						id,
						card.labelIds,
					]),
				]
			: (await this.#trello.getCards(boardId)).map((card) => [card.id, card.idLabels]);
		const visibleIds = new Set(visible.map((card) => card.id));
		return Object.fromEntries(
			candidates.filter(([id, labelIds]) => !visibleIds.has(id) && labelIds.length > 0),
		);
	}
}
