/**
 * SQLite storage for the recent message about each card, so that it can be edited when more changes arrive.
 *
 * @author Braydon (Rainnny)
 */
import type { DatabaseSync } from "node:sqlite";
import type { BoardEvent } from "../trello/types.js";

/** The last message a link posted about a card. */
export interface CardMessage {
	linkId: number;
	/** The channel the message is in. */
	channelId: string;
	cardId: string;
	messageId: string;
	/** Changes the message is known to show. */
	events: BoardEvent[];
	/** Changes of an edit that was started but never confirmed, so the message may or may not show them. */
	pendingEvents: BoardEvent[];
	/** Local time of the post. Edits do not move it. */
	postedAt: number;
}

/** Remembers card messages across restarts. Rows disappear with their link. */
export class CardMessageRepository {
	readonly #database: DatabaseSync;

	constructor(database: DatabaseSync) {
		this.#database = database;
	}

	/** The message for a card if it was posted since the given time, or still has an unconfirmed edit. */
	find(linkId: number, cardId: string, postedSince: number): CardMessage | null {
		const row = this.#database
			.prepare(
				`SELECT card_messages.*, links.channel_id FROM card_messages JOIN links ON links.id = link_id
				WHERE link_id = ? AND card_id = ? AND (posted_at >= ? OR pending_events <> '[]')`,
			)
			.get(linkId, cardId, postedSince);
		return row
			? {
					linkId,
					channelId: String(row.channel_id),
					cardId,
					messageId: String(row.message_id),
					events: JSON.parse(String(row.events)),
					pendingEvents: JSON.parse(String(row.pending_events)),
					postedAt: Number(row.posted_at),
				}
			: null;
	}

	/** Stores a message in place of the card's previous one, unless the link was removed or moved in the meantime. */
	save(message: CardMessage): void {
		this.#database
			.prepare(
				`INSERT INTO card_messages (link_id, card_id, message_id, events, pending_events, posted_at)
				SELECT id, ?, ?, ?, ?, ? FROM links WHERE id = ? AND channel_id = ?
				ON CONFLICT (link_id, card_id) DO UPDATE SET message_id = excluded.message_id,
				events = excluded.events, pending_events = excluded.pending_events, posted_at = excluded.posted_at`,
			)
			.run(
				message.cardId,
				message.messageId,
				JSON.stringify(message.events),
				JSON.stringify(message.pendingEvents),
				message.postedAt,
				message.linkId,
				message.channelId,
			);
	}

	delete(linkId: number, cardId: string): void {
		this.#database
			.prepare("DELETE FROM card_messages WHERE link_id = ? AND card_id = ?")
			.run(linkId, cardId);
	}

	/** Forgets messages posted before the given time, keeping those with an unconfirmed edit. */
	deleteStale(postedBefore: number): void {
		this.#database
			.prepare("DELETE FROM card_messages WHERE posted_at < ? AND pending_events = '[]'")
			.run(postedBefore);
	}
}
