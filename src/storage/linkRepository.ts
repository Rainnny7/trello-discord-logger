/**
 * SQLite storage for board-to-channel links.
 *
 * @author Braydon (Rainnny)
 */
import type { DatabaseSync, SQLOutputValue } from "node:sqlite";
import { EVENT_CATEGORIES } from "../trello/types.js";
import { runInTransaction } from "./database.js";
import type { BoardLink, LinkFilters, LinkStore, MoveResult } from "./types.js";

/** A link plus the local time from which it logs changes, which only syncing needs. */
export interface ActiveBoardLink extends BoardLink {
	startsAt: number;
}

function toLink(row: Record<string, SQLOutputValue>): ActiveBoardLink {
	return {
		id: Number(row.id),
		guildId: String(row.guild_id),
		channelId: String(row.channel_id),
		boardId: String(row.board_id),
		boardName: String(row.board_name),
		categories: JSON.parse(String(row.categories)),
		listIds: JSON.parse(String(row.list_ids)),
		labelIds: JSON.parse(String(row.label_ids)),
		paused: row.paused === 1,
		startsAt: Number(row.starts_at),
	};
}

function toPublicLink({ startsAt: _startsAt, ...link }: ActiveBoardLink): BoardLink {
	return link;
}

/** Stores links for the Discord commands and for syncing. */
export class LinkRepository implements LinkStore {
	readonly #database: DatabaseSync;

	constructor(database: DatabaseSync) {
		this.#database = database;
	}

	create(link: Pick<BoardLink, "guildId" | "channelId" | "boardId" | "boardName">): BoardLink | null {
		const row = this.#database
			.prepare(
				`INSERT INTO links (guild_id, channel_id, board_id, board_name, categories, starts_at)
				VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (channel_id, board_id) DO NOTHING RETURNING *`,
			)
			.get(
				link.guildId,
				link.channelId,
				link.boardId,
				link.boardName,
				JSON.stringify(EVENT_CATEGORIES),
				Date.now(),
			);
		return row ? toPublicLink(toLink(row)) : null;
	}

	get(guildId: string, id: number): BoardLink | null {
		const row = this.#database
			.prepare("SELECT * FROM links WHERE guild_id = ? AND id = ?")
			.get(guildId, id);
		return row ? toPublicLink(toLink(row)) : null;
	}

	listByGuild(guildId: string): BoardLink[] {
		return this.#database
			.prepare("SELECT * FROM links WHERE guild_id = ? ORDER BY id")
			.all(guildId)
			.map((row) => toPublicLink(toLink(row)));
	}

	/** Every unpaused link across all guilds. */
	listActive(): ActiveBoardLink[] {
		return this.#database.prepare("SELECT * FROM links WHERE paused = 0 ORDER BY id").all().map(toLink);
	}

	/** Keeps stored board names current after a rename on Trello. */
	renameBoard(boardId: string, boardName: string): void {
		this.#database.prepare("UPDATE links SET board_name = ? WHERE board_id = ?").run(boardName, boardId);
	}

	update(
		guildId: string,
		id: number,
		changes: Partial<LinkFilters & { paused: boolean }>,
	): BoardLink | null {
		const current = this.get(guildId, id);
		if (!current) {
			return null;
		}
		const updated = { ...current, ...changes };
		// Resuming moves the start time forward, so nothing that happened while paused is ever posted.
		const resumedAt = current.paused && !updated.paused ? Date.now() : null;
		this.#database
			.prepare(
				`UPDATE links SET categories = ?, list_ids = ?, label_ids = ?, paused = ?,
				starts_at = COALESCE(?, starts_at) WHERE id = ?`,
			)
			.run(
				JSON.stringify(updated.categories),
				JSON.stringify(updated.listIds),
				JSON.stringify(updated.labelIds),
				updated.paused ? 1 : 0,
				resumedAt,
				id,
			);
		if (updated.paused) {
			this.#database.prepare("DELETE FROM queued_events WHERE link_id = ?").run(id);
			this.#database.prepare("DELETE FROM delivery_errors WHERE link_id = ?").run(id);
			this.#database.prepare("DELETE FROM card_messages WHERE link_id = ?").run(id);
		}
		return this.get(guildId, id);
	}

	move(guildId: string, id: number, channelId: string): MoveResult {
		const current = this.get(guildId, id);
		if (!current) {
			return { result: "missing" };
		}
		if (current.channelId === channelId) {
			return { result: "moved", link: current };
		}
		const conflict = this.#database
			.prepare("SELECT * FROM links WHERE channel_id = ? AND board_id = ?")
			.get(channelId, current.boardId);
		if (conflict) {
			return { result: "conflict", link: toPublicLink(toLink(conflict)) };
		}
		runInTransaction(this.#database, () => {
			this.#database.prepare("UPDATE links SET channel_id = ? WHERE id = ?").run(channelId, id);
			// Both belong to the old channel: its messages cannot be edited from the new one.
			this.#database.prepare("DELETE FROM card_messages WHERE link_id = ?").run(id);
			this.#database.prepare("DELETE FROM delivery_errors WHERE link_id = ?").run(id);
		});
		return { result: "moved", link: { ...current, channelId } };
	}

	remove(guildId: string, id: number): boolean {
		const result = this.#database
			.prepare("DELETE FROM links WHERE guild_id = ? AND id = ?")
			.run(guildId, id);
		return result.changes > 0;
	}

	removeByGuild(guildId: string): void {
		this.#database.prepare("DELETE FROM links WHERE guild_id = ?").run(guildId);
	}

	removeByChannel(channelId: string): void {
		this.#database.prepare("DELETE FROM links WHERE channel_id = ?").run(channelId);
	}
}
