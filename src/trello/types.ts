/**
 * Domain types for Trello data, shared by syncing, storage and Discord rendering.
 *
 * @author Braydon (Rainnny)
 */

/** Every category of change a link can include or exclude. Stored in the database, so never rename one. */
export const EVENT_CATEGORIES = [
	"cards",
	"moves",
	"comments",
	"checklists",
	"labels",
	"members",
	"dates",
	"attachments",
	"lists",
	"board",
] as const;

/** A category of change, used by per-link event filters. */
export type EventCategory = (typeof EVENT_CATEGORIES)[number];

/** What happened, for changes that deserve their own icon rather than their category's. */
export type ChangeKind =
	"created" | "edited" | "archived" | "restored" | "deleted" | "completed" | "reopened" | "skipped";

/** A named Trello object, such as a board, list or label. */
export interface TrelloReference {
	id: string;
	name: string;
}

/** A Trello label. The name may be empty, in which case the colour identifies it. */
export interface TrelloLabel extends TrelloReference {
	color: string | null;
}

/** A card mentioned by an event. The URL is null once the card has been deleted. */
export interface TrelloCardReference extends TrelloReference {
	url: string | null;
}

/** One Trello change, normalised from a raw action and ready to filter, queue and render. */
export interface BoardEvent {
	/** Unique per change. One Trello action can hold several, so this is not always an action id. */
	id: string;
	category: EventCategory;
	/** Null when the category says enough. */
	kind: ChangeKind | null;
	board: TrelloReference & { url: string };
	card: TrelloCardReference | null;
	/** The list the card was in after the change, or null if that is not known for certain. */
	list: TrelloReference | null;
	/** Who made the change, or null if Trello does not say. */
	actor: TrelloReference | null;
	/**
	 * Past-tense sentence fragment without the actor or card, e.g. "moved from **To Do** to **Done**". Must also
	 * read well on its own if there is no actor. Discord markdown, already escaped.
	 */
	summary: string;
	/** Names that complete the summary, such as the items added to a checklist. Raw and unescaped. */
	items: string[];
	/** Longer user text such as a comment or new description. Raw and unescaped. */
	detail: string | null;
	/** ISO 8601 time of the change. */
	occurredAt: string;
	/** Lists the card is in or moved between, used by list filters. */
	listIds: string[];
	/** Labels on the card, plus any added or removed by this event, used by label filters. */
	labelIds: string[];
}

/** The Trello reads that the Discord commands need. Implemented by TrelloClient. */
export interface TrelloDirectory {
	/** Open boards the configured account can see. Briefly cached, because autocomplete calls it per keystroke. */
	getBoards(): Promise<TrelloReference[]>;
	getLists(boardId: string): Promise<TrelloReference[]>;
	getLabels(boardId: string): Promise<TrelloLabel[]>;
}
