/**
 * Turns raw Trello actions into the board events that are filtered, queued and rendered.
 *
 * @author Braydon (Rainnny)
 */
import type { TrelloAction, TrelloActionObject } from "./actionTypes.js";
import { escapeMarkdown } from "./markdown.js";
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

function timestamp(date: string): string {
	return `<t:${Math.floor(Date.parse(date) / 1000)}:f>`;
}

function describeDate(label: string, before: string | null | undefined, after: string | null | undefined) {
	if (!after) {
		return `removed the ${label} date`;
	}
	return `${before ? "changed" : "set"} the ${label} date to ${timestamp(after)}`;
}

function describeCardUpdate({ data }: TrelloAction): Description | null {
	const old = data.old ?? {};
	const card = data.card ?? {};
	if ("closed" in old) {
		return card.closed
			? { category: "cards", kind: "archived", summary: "archived the card" }
			: { category: "cards", kind: "restored", summary: "unarchived the card" };
	}
	if ("idList" in old) {
		return {
			category: "moves",
			summary: `moved from ${bold(data.listBefore, "a list")} to ${bold(data.listAfter, "another list")}`,
		};
	}
	if ("name" in old) {
		return {
			category: "cards",
			kind: "edited",
			summary: `renamed the card from ${bold(old, "an untitled card")} to ${bold(card, "an untitled card")}`,
		};
	}
	if ("desc" in old) {
		return card.desc
			? { category: "cards", kind: "edited", summary: "changed the description", detail: card.desc }
			: { category: "cards", kind: "edited", summary: "removed the description" };
	}
	const changes: string[] = [];
	if ("start" in old) {
		changes.push(describeDate("start", old.start, card.start));
	}
	if ("due" in old) {
		changes.push(describeDate("due", old.due, card.due));
	}
	if ("dueComplete" in old) {
		changes.push(`marked the due date ${card.dueComplete ? "complete" : "incomplete"}`);
	}
	if (changes.length === 0) {
		return null;
	}
	const isCompleted = "dueComplete" in old && card.dueComplete === true;
	return {
		category: "dates",
		kind: isCompleted ? "completed" : undefined,
		summary: changes.join(" and "),
	};
}

function describeListUpdate({ data }: TrelloAction): Description | null {
	const old = data.old ?? {};
	if ("closed" in old) {
		const list = bold(data.list, "(unnamed)");
		return data.list?.closed
			? { category: "lists", kind: "archived", summary: `archived the list ${list}` }
			: { category: "lists", kind: "restored", summary: `unarchived the list ${list}` };
	}
	if ("name" in old) {
		return {
			category: "lists",
			kind: "edited",
			summary: `renamed the list ${bold(old, "(unnamed)")} to ${bold(data.list, "(unnamed)")}`,
		};
	}
	return null;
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

function describe(action: TrelloAction): Description | null {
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
		case "updateCard":
			return describeCardUpdate(action);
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
		case "updateList":
			return describeListUpdate(action);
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
		case "updateBoard":
			return data.old && "name" in data.old
				? {
						category: "board",
						kind: "edited",
						summary: `renamed the board from ${bold(data.old, "(unnamed)")} to ${bold(data.board, "(unnamed)")}`,
					}
				: null;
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

/** Normalises one raw action, or returns null for changes that are not worth logging. */
export function mapAction(action: TrelloAction): BoardEvent | null {
	const board = action.data.board;
	const description = describe(action);
	if (!description || !board?.id) {
		return null;
	}
	const { data, memberCreator } = action;
	const actorId = memberCreator?.id ?? action.idMemberCreator;
	const actorName = memberCreator?.fullName || memberCreator?.username;
	const listIds = [data.list?.id, data.listBefore?.id, data.listAfter?.id, data.card?.idList];
	return {
		id: action.id,
		category: description.category,
		kind: description.kind ?? null,
		board: {
			id: board.id,
			name: board.name ?? "Unknown board",
			url: `https://trello.com/b/${board.shortLink ?? board.id}`,
		},
		card: cardReference(action),
		list: listAfterChange(action),
		// Trello does not always say who made a change.
		actor: actorId && actorName ? { id: actorId, name: actorName } : null,
		summary: description.summary,
		items: [],
		detail: description.detail || null,
		occurredAt: action.date,
		listIds: [...new Set(listIds.filter((id) => id !== undefined))],
		labelIds: [],
	};
}
