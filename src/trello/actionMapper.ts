/**
 * Turns raw Trello actions into the board events that are filtered, queued and rendered.
 *
 * @author Braydon (Rainnny)
 */
import type { TrelloAction, TrelloActionObject } from "./actionTypes.js";
import { escapeMarkdown, formatTimestamp } from "./markdown.js";
import type { BoardEvent, ChangeKind, EventCategory, TrelloCardReference, TrelloReference } from "./types.js";

interface Description {
	category: EventCategory;
	kind?: ChangeKind;
	summary: string;
	detail?: string | null;
}

function bold(object: TrelloActionObject | undefined, fallback: string): string {
	const name = escapeMarkdown(object?.name ?? "");
	return name ? `**${name}**` : fallback;
}

function describeDate(label: string, before: string | null | undefined, after: string | null | undefined) {
	if (!after) {
		return `removed the ${label} date`;
	}
	return `${before ? "changed" : "set"} the ${label} date to ${formatTimestamp(after)}`;
}

// One action can change several fields, and each belongs to its own category filter.
function describeCardUpdate({ data }: TrelloAction): Description[] {
	const old = data.old ?? {};
	const card = data.card ?? {};
	const changes: Description[] = [];
	if ("closed" in old) {
		changes.push(
			card.closed
				? { category: "cards", kind: "archived", summary: "archived the card" }
				: { category: "cards", kind: "restored", summary: "unarchived the card" },
		);
	}
	if ("idList" in old) {
		changes.push({
			category: "moves",
			summary: `moved from ${bold(data.listBefore, "a list")} to ${bold(data.listAfter, "another list")}`,
		});
	}
	if ("name" in old) {
		changes.push({
			category: "cards",
			kind: "edited",
			summary: `renamed the card from ${bold(old, "an untitled card")} to ${bold(card, "an untitled card")}`,
		});
	}
	if ("desc" in old) {
		changes.push(
			card.desc
				? { category: "cards", kind: "edited", summary: "changed the description", detail: card.desc }
				: { category: "cards", kind: "edited", summary: "removed the description" },
		);
	}
	const dateChanges: string[] = [];
	if ("start" in old) {
		dateChanges.push(describeDate("start", old.start, card.start));
	}
	if ("due" in old) {
		dateChanges.push(describeDate("due", old.due, card.due));
	}
	if ("dueComplete" in old) {
		dateChanges.push(`marked the due date ${card.dueComplete ? "complete" : "incomplete"}`);
	}
	if (dateChanges.length > 0) {
		const isCompleted = "dueComplete" in old && card.dueComplete === true;
		changes.push({
			category: "dates",
			kind: isCompleted ? "completed" : undefined,
			summary: dateChanges.join(" and "),
		});
	}
	return changes;
}

function describeListUpdate({ data }: TrelloAction): Description[] {
	const old = data.old ?? {};
	const list = bold(data.list, "(unnamed)");
	const changes: Description[] = [];
	if ("closed" in old) {
		changes.push(
			data.list?.closed
				? { category: "lists", kind: "archived", summary: `archived the list ${list}` }
				: { category: "lists", kind: "restored", summary: `unarchived the list ${list}` },
		);
	}
	if ("name" in old) {
		changes.push({
			category: "lists",
			kind: "edited",
			summary: `renamed the list ${bold(old, "(unnamed)")} to ${list}`,
		});
	}
	return changes;
}

function describeBoardUpdate({ data }: TrelloAction): Description[] {
	const old = data.old ?? {};
	const changes: Description[] = [];
	if ("closed" in old) {
		changes.push(
			data.board?.closed
				? { category: "board", kind: "archived", summary: "closed the board" }
				: { category: "board", kind: "restored", summary: "reopened the board" },
		);
	}
	if ("name" in old) {
		changes.push({
			category: "board",
			kind: "edited",
			summary: `renamed the board from ${bold(old, "(unnamed)")} to ${bold(data.board, "(unnamed)")}`,
		});
	}
	return changes;
}

function describeBoardMember(action: TrelloAction, template: (member: string) => string): Description {
	const name = action.member?.fullName ?? action.member?.username;
	return { category: "board", summary: template(bold({ name }, "a member")) };
}

function describeCardMember(action: TrelloAction, added: boolean): Description {
	const memberId = action.data.idMember ?? action.member?.id;
	if (memberId !== undefined && memberId === action.idMemberCreator) {
		return { category: "members", summary: added ? "joined the card" : "left the card" };
	}
	const name = action.member?.fullName ?? action.member?.username;
	const member = bold({ name }, "a member");
	return {
		category: "members",
		summary: added ? `added ${member}` : `removed ${member}`,
	};
}

function describe(action: TrelloAction): Description[] {
	switch (action.type) {
		case "updateCard":
			return describeCardUpdate(action);
		case "updateList":
			return describeListUpdate(action);
		case "updateBoard":
			return describeBoardUpdate(action);
		default: {
			const description = describeSingleChange(action);
			return description ? [description] : [];
		}
	}
}

function describeSingleChange(action: TrelloAction): Description | null {
	const { data } = action;
	const checklist = bold(data.checklist, "a checklist");
	const checkItem = bold(data.checkItem, "an item");
	const attachment = bold(data.attachment, "an attachment");
	const list = bold(data.list, "a list");

	switch (action.type) {
		case "createCard":
		case "emailCard":
			return { category: "cards", kind: "created", summary: "created the card" };
		case "copyCard":
			return {
				category: "cards",
				kind: "created",
				summary: `copied the card from ${bold(data.cardSource, "another card")}`,
			};
		case "convertToCardFromCheckItem":
			return {
				category: "cards",
				kind: "created",
				summary: "converted a checklist item into this card",
			};
		case "deleteCard":
			return { category: "cards", kind: "deleted", summary: "deleted the card" };
		case "moveCardFromBoard":
			return {
				category: "moves",
				summary: `moved the card to ${otherBoard(data.boardTarget)}`,
			};
		case "moveCardToBoard":
			return {
				category: "moves",
				summary: `moved the card here from ${otherBoard(data.boardSource)}`,
			};
		case "commentCard":
			return { category: "comments", summary: "commented", detail: data.text };
		case "addChecklistToCard":
		case "copyChecklist":
			return { category: "checklists", summary: `added the checklist ${checklist}` };
		case "removeChecklistFromCard":
			return { category: "checklists", summary: `removed the checklist ${checklist}` };
		case "updateChecklist":
			return data.old && "name" in data.old
				? {
						category: "checklists",
						kind: "edited",
						summary: `renamed the checklist ${bold(data.old, "(unnamed)")} to ${checklist}`,
					}
				: null;
		case "updateCheckItemStateOnCard":
			return data.checkItem?.state === "complete"
				? {
						category: "checklists",
						kind: "completed",
						summary: `completed ${checkItem} in ${checklist}`,
					}
				: {
						category: "checklists",
						kind: "reopened",
						summary: `unchecked ${checkItem} in ${checklist}`,
					};
		case "addMemberToCard":
			return describeCardMember(action, true);
		case "removeMemberFromCard":
			return describeCardMember(action, false);
		case "addAttachmentToCard":
			return {
				category: "attachments",
				summary: `attached ${attachment}`,
				detail: data.attachment?.url,
			};
		case "deleteAttachmentFromCard":
			return { category: "attachments", summary: `removed the attachment ${attachment}` };
		case "createList":
			return { category: "lists", kind: "created", summary: `created the list ${list}` };
		case "moveListFromBoard":
			return {
				category: "lists",
				summary: `moved the list ${list} to ${otherBoard(data.boardTarget)}`,
			};
		case "moveListToBoard":
			return {
				category: "lists",
				summary: `moved the list ${list} here from ${otherBoard(data.boardSource)}`,
			};
		case "addMemberToBoard":
			return describeBoardMember(action, (member) => `added ${member} to the board`);
		case "makeAdminOfBoard":
			return describeBoardMember(action, (member) => `made ${member} a board admin`);
		case "makeNormalMemberOfBoard":
			return describeBoardMember(action, (member) => `made ${member} a normal board member`);
		case "makeObserverOfBoard":
			return describeBoardMember(action, (member) => `made ${member} a board observer`);
		default:
			return null;
	}
}

// Trello usually sends only the other board's id, so there is often no name to show.
function otherBoard(board: TrelloActionObject | undefined): string {
	return board?.name ? `the board ${bold(board, "")}` : "another board";
}

function cardReference(action: TrelloAction): TrelloCardReference | null {
	const card = action.data.card;
	if (!card?.id) {
		return null;
	}
	return {
		id: card.id,
		// Deleted cards no longer have a name, only their number on the board.
		name: card.name ?? (card.idShort === undefined ? "Unknown card" : `Card #${card.idShort}`),
		url: action.type === "deleteCard" ? null : `https://trello.com/c/${card.shortLink ?? card.id}`,
	};
}

function listAfterChange({ type, data }: TrelloAction): TrelloReference | null {
	const list = data.listAfter ?? data.list;
	// A card that left the board is no longer in any of its lists.
	if (!data.card || type === "moveCardFromBoard" || !list?.id || !list.name) {
		return null;
	}
	return { id: list.id, name: list.name };
}

/** Normalises one raw action into an event per change, or none for changes that are not worth logging. */
export function mapAction(action: TrelloAction): BoardEvent[] {
	const board = action.data.board;
	if (!board?.id) {
		return [];
	}
	const { data, memberCreator } = action;
	const actorId = memberCreator?.id ?? action.idMemberCreator;
	const actorName = memberCreator?.fullName || memberCreator?.username;
	const listIds = [data.list?.id, data.listBefore?.id, data.listAfter?.id, data.card?.idList];
	const surroundings = {
		board: {
			id: board.id,
			name: board.name ?? "Unknown board",
			url: `https://trello.com/b/${board.shortLink ?? board.id}`,
		},
		card: cardReference(action),
		list: listAfterChange(action),
		// Trello does not always say who made a change.
		actor: actorId && actorName ? { id: actorId, name: actorName } : null,
		occurredAt: action.date,
	};
	return describe(action).map((description, position) => ({
		...surroundings,
		// Queued events must have different ids, which also stay the same if the action is read again.
		id: position === 0 ? action.id : `${action.id}-${position}`,
		category: description.category,
		kind: description.kind ?? null,
		summary: description.summary,
		items: [],
		detail: description.detail || null,
		listIds: [...new Set(listIds.filter((id) => id !== undefined))],
		labelIds: [],
	}));
}
