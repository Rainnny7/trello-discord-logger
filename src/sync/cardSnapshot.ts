/**
 * Finds label and check item changes, which Trello leaves out of board actions, by comparing card snapshots.
 *
 * @author Braydon (Rainnny)
 */
import { randomUUID } from "node:crypto";
import type { BoardSnapshot, SnapshotRepository } from "../storage/snapshotRepository.js";
import { escapeMarkdown } from "../trello/markdown.js";
import type { TrelloCardSnapshot, TrelloClient } from "../trello/trelloClient.js";
import type { BoardEvent, ChangeKind, EventCategory, TrelloLabel } from "../trello/types.js";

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

function toSnapshot(cards: TrelloCardSnapshot[]): BoardSnapshot {
	const byId = (first: { id: string }, second: { id: string }) => first.id.localeCompare(second.id);
	// Everything is sorted so that an unchanged board always serialises identically.
	return Object.fromEntries(
		cards.toSorted(byId).map((card) => [
			card.id,
			{
				labelIds: card.idLabels.toSorted(),
				checklists: Object.fromEntries(
					card.checklists
						.toSorted(byId)
						.map((checklist) => [
							checklist.id,
							Object.fromEntries(
								checklist.checkItems.toSorted(byId).map((item) => [item.id, item.name]),
							),
						]),
				),
			},
		]),
	);
}

function bold(name: string, fallback: string): string {
	const escaped = escapeMarkdown(name);
	return escaped ? `**${escaped}**` : fallback;
}

/** One difference, worded without an author because Trello does not say who made it. */
interface CardChange {
	category: EventCategory;
	kind?: ChangeKind;
	summary: string;
	items?: string[];
	removedLabelId?: string;
}

function describeChanges(
	previous: BoardSnapshot[string],
	card: TrelloCardSnapshot,
	labels: Map<string, TrelloLabel>,
): CardChange[] {
	const changes: CardChange[] = [];
	const labelName = (id: string) => bold(labels.get(id)?.name || labels.get(id)?.color || "", "(unnamed)");
	for (const id of card.idLabels.filter((id) => !previous.labelIds.includes(id))) {
		changes.push({ category: "labels", summary: `Label ${labelName(id)} added` });
	}
	for (const id of previous.labelIds.filter((id) => !card.idLabels.includes(id))) {
		changes.push({
			category: "labels",
			summary: `Label ${labelName(id)} removed`,
			removedLabelId: id,
		});
	}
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
			const oldName = before[item.id];
			if (oldName !== undefined && oldName !== item.name) {
				const summary = `Item ${bold(oldName, "(unnamed)")} renamed to ${bold(item.name, "(unnamed)")} in ${name}`;
				changes.push({ category: "checklists", kind: "edited", summary });
			}
		}
		const currentIds = new Set(checklist.checkItems.map((item) => item.id));
		const removed = Object.entries(before).filter(([id]) => !currentIds.has(id));
		if (removed.length > 0) {
			const items = removed.map(([, itemName]) => itemName);
			changes.push({ category: "checklists", summary: `Removed from ${name}`, items });
		}
	}
	return changes;
}

/** Reads a board's cards and reports what changed since the stored snapshot. Saving is left to the caller. */
export class CardSnapshotWatcher {
	readonly #trello: TrelloClient;
	readonly #snapshots: SnapshotRepository;
	// In memory only: after a restart every existing link is older than the stored snapshot.
	readonly #lastReadAt = new Map<string, number>();

	constructor(trello: TrelloClient, snapshots: SnapshotRepository) {
		this.#trello = trello;
		this.#snapshots = snapshots;
	}

	async read(boardId: string, boardName: string): Promise<CardChanges> {
		const readAt = Date.now();
		const cards = await this.#trello.getCardSnapshots(boardId);
		const previous = this.#snapshots.get(boardId);
		const changed = cards.flatMap((card) => {
			// A card not seen last time is new, unarchived or moved in, which its own action reports.
			const before = previous?.[card.id];
			return before ? [{ card, before }] : [];
		});
		const labelsChanged = changed.some(
			({ card, before }) => card.idLabels.toSorted().join() !== before.labelIds.join(),
		);
		const labels = new Map(
			(labelsChanged ? await this.#trello.getLabels(boardId) : []).map((label) => [label.id, label]),
		);
		const occurredAt = new Date(readAt + this.#trello.clockOffsetMs).toISOString();
		const events = changed.flatMap(({ card, before }) =>
			describeChanges(before, card, labels).map(
				({ category, kind, summary, items, removedLabelId }) => ({
					id: `snapshot-${randomUUID()}`,
					category,
					kind: kind ?? null,
					board: { id: boardId, name: boardName, url: `https://trello.com/b/${boardId}` },
					card: { id: card.id, name: card.name, url: `https://trello.com/c/${card.shortLink}` },
					// Only the list's id is known here. The poller fills in the list.
					list: null,
					actor: null,
					summary,
					items: items ?? [],
					detail: null,
					occurredAt,
					listIds: [card.idList],
					labelIds: removedLabelId ? [...card.idLabels, removedLabelId] : card.idLabels,
				}),
			),
		);
		return {
			cards,
			snapshot: toSnapshot(cards),
			events,
			baselineAt: this.#lastReadAt.get(boardId) ?? Number.POSITIVE_INFINITY,
			readAt,
		};
	}

	/** Stores what was read. Call inside the transaction that queues its events. */
	save(boardId: string, changes: CardChanges): void {
		this.#snapshots.set(boardId, changes.snapshot);
		this.#lastReadAt.set(boardId, changes.readAt);
	}
}
