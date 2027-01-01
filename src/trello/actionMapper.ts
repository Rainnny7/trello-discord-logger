/**
 * Turns raw Trello actions into the board events that are filtered, queued and rendered.
 *
 * @author Braydon (Rainnny)
 */
import type { TrelloAction, TrelloActionObject } from "./actionTypes.js";
import { escapeMarkdown } from "./markdown.js";
import type { BoardEvent, EventCategory, TrelloCardReference } from "./types.js";

interface Description {
	category: EventCategory;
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
		return { category: "cards", summary: card.closed ? "archived the card" : "unarchived the card" };
	}
	if ("idList" in old) {
		return {
			category: "moves",
			summary: `moved the card from ${bold(data.listBefore, "a list")} to ${bold(data.listAfter, "another list")}`,
		};
	}
	if ("name" in old) {
		return {
			category: "cards",
			summary: `renamed the card from ${bold(old, "an untitled card")} to ${bold(card, "an untitled card")}`,
		};
	}
	if ("desc" in old) {
		return card.desc
			? { category: "cards", summary: "changed the description", detail: card.desc }
			: { category: "cards", summary: "removed the description" };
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
	return changes.length > 0 ? { category: "dates", summary: changes.join(" and ") } : null;
}

function describeListUpdate({ data }: TrelloAction): Description | null {
	const old = data.old ?? {};
	if ("closed" in old) {
		const verb = data.list?.closed ? "archived" : "unarchived";
		return { category: "lists", summary: `${verb} the list ${bold(data.list, "(unnamed)")}` };
	}
	if ("name" in old) {
		return {
			category: "lists",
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
		summary: added ? `added ${member} to the card` : `removed ${member} from the card`,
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
			return { category: "cards", summary: `created the card in ${list}` };
		case "copyCard":
			return {
				category: "cards",
				summary: `copied the card from ${bold(data.cardSource, "another card")} into ${list}`,
			};
		case "convertToCardFromCheckItem":
			return { category: "cards", summary: "converted a checklist item into this card" };
		case "deleteCard":
			return { category: "cards", summary: `deleted the card from ${list}` };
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
						summary: `renamed the checklist ${bold(data.old, "(unnamed)")} to ${checklist}`,
					}
				: null;
		case "updateCheckItemStateOnCard":
			return {
				category: "checklists",
				summary: `${data.checkItem?.state === "complete" ? "completed" : "unchecked"} ${checkItem} in ${checklist}`,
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
			return { category: "lists", summary: `created the list ${list}` };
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

/** Normalises one raw action, or returns null for changes that are not worth logging. */
export function mapAction(action: TrelloAction): BoardEvent | null {
	const board = action.data.board;
	const description = describe(action);
	if (!description || !board?.id) {
		return null;
	}
	const { data, memberCreator } = action;
	const listIds = [data.list?.id, data.listBefore?.id, data.listAfter?.id, data.card?.idList];
	return {
		id: action.id,
		category: description.category,
		board: {
			id: board.id,
			name: board.name ?? "Unknown board",
			url: `https://trello.com/b/${board.shortLink ?? board.id}`,
		},
		card: cardReference(action),
		actor: {
			id: memberCreator?.id ?? action.idMemberCreator ?? "unknown",
			name: memberCreator?.fullName || memberCreator?.username || "Someone",
			// Trello returns a base address; the size has to be appended to get an image.
			avatarUrl: memberCreator?.avatarUrl ? `${memberCreator.avatarUrl}/50.png` : null,
		},
		summary: description.summary,
		detail: description.detail || null,
		occurredAt: action.date,
		listIds: [...new Set(listIds.filter((id) => id !== undefined))],
		labelIds: [],
	};
}
