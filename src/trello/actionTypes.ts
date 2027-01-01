/**
 * Raw Trello action payloads and the action types the logger asks Trello for.
 *
 * @author Braydon (Rainnny)
 */

/**
 * Every action type the mapper understands, sent as the `filter` parameter. Trello never returns comment
 * edits and deletions, board member removals, or label and check item changes (other than ticking one) from
 * board actions, even when they are named here; the last two are found by comparing snapshots instead.
 */
export const REQUESTED_ACTION_TYPES = [
	"createCard",
	"emailCard",
	"copyCard",
	"convertToCardFromCheckItem",
	"deleteCard",
	"updateCard",
	"moveCardFromBoard",
	"moveCardToBoard",
	"commentCard",
	"addChecklistToCard",
	"removeChecklistFromCard",
	"updateChecklist",
	"copyChecklist",
	"updateCheckItemStateOnCard",
	"addMemberToCard",
	"removeMemberFromCard",
	"addAttachmentToCard",
	"deleteAttachmentFromCard",
	"createList",
	"updateList",
	"moveListFromBoard",
	"moveListToBoard",
	"updateBoard",
	"addMemberToBoard",
	"makeAdminOfBoard",
	"makeNormalMemberOfBoard",
	"makeObserverOfBoard",
] as const;

/** A named object as embedded in action data. Trello omits fields it no longer knows. */
export interface TrelloActionObject {
	id?: string;
	name?: string;
}

/** A card as embedded in action data: only the identifying fields plus whatever the action changed. */
export interface TrelloActionCard extends TrelloActionObject {
	idShort?: number;
	shortLink?: string;
	idList?: string;
	closed?: boolean;
	desc?: string;
	due?: string | null;
	dueComplete?: boolean;
	start?: string | null;
}

/** A member as returned alongside an action. */
export interface TrelloActionMember {
	id?: string;
	fullName?: string;
	username?: string;
}

/** One entry of Trello's action log. */
export interface TrelloAction {
	id: string;
	type: string;
	date: string;
	idMemberCreator?: string;
	memberCreator?: TrelloActionMember;
	member?: TrelloActionMember;
	data: {
		board?: TrelloActionObject & { shortLink?: string; closed?: boolean };
		card?: TrelloActionCard;
		cardSource?: TrelloActionCard;
		list?: TrelloActionObject & { closed?: boolean };
		listBefore?: TrelloActionObject;
		listAfter?: TrelloActionObject;
		boardSource?: TrelloActionObject;
		boardTarget?: TrelloActionObject;
		checklist?: TrelloActionObject;
		checkItem?: TrelloActionObject & { state?: string };
		attachment?: TrelloActionObject & { url?: string };
		text?: string;
		/** The member added to or removed from a card. */
		idMember?: string;
		old?: {
			name?: string;
			desc?: string;
			closed?: boolean;
			idList?: string;
			due?: string | null;
			dueComplete?: boolean;
			start?: string | null;
			pos?: number;
		};
	};
}
