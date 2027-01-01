/**
 * Minimal read-only client for the Trello REST API.
 *
 * @author Braydon (Rainnny)
 */
import { setTimeout as delay } from "node:timers/promises";
import { REQUESTED_ACTION_TYPES, type TrelloAction } from "./actionTypes.js";
import type { TrelloDirectory, TrelloLabel, TrelloReference } from "./types.js";

const BASE_URL = "https://api.trello.com/1";
const REQUEST_TIMEOUT_MS = 15_000;
const PAGE_SIZE = 1000;
/** Most labels Trello returns for a board. It offers no way to page through the rest. */
export const MAXIMUM_LABELS = 1000;
const MAXIMUM_ATTEMPTS = 4;
const BOARDS_CACHE_MS = 60_000;
const BOARD_CONTENTS_CACHE_MS = 15_000;

const ACTION_PARAMETERS = {
	filter: REQUESTED_ACTION_TYPES.join(","),
	memberCreator_fields: "fullName,username",
	member_fields: "fullName,username",
};

/** A failed Trello request. The status is 0 when no response arrived. Never contains credentials. */
export class TrelloError extends Error {
	readonly status: number;

	constructor(status: number, message: string) {
		super(message);
		this.name = "TrelloError";
		this.status = status;
	}
}

/** Where a card currently sits, which most actions do not say. */
export interface TrelloCardPlacement {
	id: string;
	idList: string;
	idLabels: string[];
}

/** A checklist item. The due date and assignee are only missing if Trello did not send them. */
export interface TrelloCheckItem extends TrelloReference {
	due?: string | null;
	idMember?: string | null;
}

/** A visible card with what is needed to spot label and check item changes. */
export interface TrelloCardSnapshot extends TrelloCardPlacement {
	name: string;
	shortLink: string;
	checklists: { id: string; name: string; checkItems: TrelloCheckItem[] }[];
}

/** Reads boards, actions and cards for one Trello account, respecting its rate limit. */
export class TrelloClient implements TrelloDirectory {
	/** How far Trello's clock is ahead of this machine's, so a wrong home PC clock does not skew link start times. */
	clockOffsetMs = 0;

	readonly #authorization: string;
	readonly #closing = new AbortController();
	readonly #cache = new Map<string, { expiresAt: number; value: Promise<unknown> }>();
	// Shared by every request, because the rate limit applies to the token as a whole.
	#blockedUntil = 0;

	constructor(apiKey: string, token: string) {
		this.#authorization = `OAuth oauth_consumer_key="${apiKey}", oauth_token="${token}"`;
	}

	/** Ends running requests and rate limit waits with an error, so that shutdown does not wait for Trello. */
	close(): void {
		this.#closing.abort();
	}

	/** Confirms the key and token work and says whose they are. */
	async verifyCredentials(): Promise<{ name: string }> {
		const member = await this.#get<{ fullName?: string; username: string }>("/members/me", {
			fields: "fullName,username",
		});
		return { name: member.fullName || member.username };
	}

	getBoards(): Promise<TrelloReference[]> {
		return this.#cached("boards", BOARDS_CACHE_MS, async () => {
			const boards = await this.#get<TrelloReference[]>("/members/me/boards", {
				filter: "open",
				fields: "name",
			});
			return boards.map(({ id, name }) => ({ id, name }));
		});
	}

	getLists(boardId: string): Promise<TrelloReference[]> {
		return this.#cached(`lists:${boardId}`, BOARD_CONTENTS_CACHE_MS, async () => {
			const lists = await this.#get<TrelloReference[]>(`/boards/${encodeURIComponent(boardId)}/lists`, {
				filter: "open",
				fields: "name",
			});
			return lists.map(({ id, name }) => ({ id, name }));
		});
	}

	getLabels(boardId: string): Promise<TrelloLabel[]> {
		return this.#cached(`labels:${boardId}`, BOARD_CONTENTS_CACHE_MS, () =>
			this.getCurrentLabels(boardId),
		);
	}

	/** A board's labels without the cache, for comparing with cards that may use a label made just now. */
	async getCurrentLabels(boardId: string): Promise<TrelloLabel[]> {
		const labels = await this.#get<TrelloLabel[]>(`/boards/${encodeURIComponent(boardId)}/labels`, {
			fields: "name,color",
			limit: String(MAXIMUM_LABELS),
		});
		return labels.map(({ id, name, color }) => ({ id, name, color }));
	}

	/** Everyone on a board, by display name. */
	async getMembers(boardId: string): Promise<TrelloReference[]> {
		const members = await this.#get<{ id: string; fullName?: string; username: string }[]>(
			`/boards/${encodeURIComponent(boardId)}/members`,
			{ fields: "fullName,username" },
		);
		return members.map(({ id, fullName, username }) => ({ id, name: fullName || username }));
	}

	/** Every requested action on a board after an action id or ISO date, oldest first. */
	async getActions(boardId: string, since: string): Promise<TrelloAction[]> {
		const actions = await this.#getAllPages<TrelloAction>(
			`/boards/${encodeURIComponent(boardId)}/actions`,
			{ ...ACTION_PARAMETERS, since },
		);
		return actions.reverse();
	}

	/** One page of the requested actions between two points, and whether that was all of them. */
	async getActionsBetween(
		boardId: string,
		since: string,
		before: string,
	): Promise<{ actions: TrelloAction[]; isComplete: boolean }> {
		const actions = await this.#get<TrelloAction[]>(`/boards/${encodeURIComponent(boardId)}/actions`, {
			...ACTION_PARAMETERS,
			since,
			before,
			limit: String(PAGE_SIZE),
		});
		return { actions, isComplete: actions.length < PAGE_SIZE };
	}

	/** Current list and labels of every card on a board, archived ones included. */
	getCards(boardId: string): Promise<TrelloCardPlacement[]> {
		return this.#getAllPages<TrelloCardPlacement>(`/boards/${encodeURIComponent(boardId)}/cards/all`, {
			fields: "idList,idLabels",
			sort: "-id",
		});
	}

	/** Every visible card on a board with its labels and checklists. */
	getCardSnapshots(boardId: string): Promise<TrelloCardSnapshot[]> {
		return this.#getAllPages<TrelloCardSnapshot>(`/boards/${encodeURIComponent(boardId)}/cards`, {
			fields: "idList,idLabels,name,shortLink",
			checklists: "all",
			checklist_fields: "name",
			sort: "-id",
		});
	}

	// Trello returns newest first, so each further page is everything before the oldest id seen so far.
	async #getAllPages<Item extends { id: string }>(
		path: string,
		parameters: Record<string, string>,
	): Promise<Item[]> {
		const items: Item[] = [];
		let before: string | undefined;
		for (;;) {
			const page = await this.#get<Item[]>(path, {
				...parameters,
				limit: String(PAGE_SIZE),
				...(before ? { before } : {}),
			});
			items.push(...page);
			const oldest = page.reduce<string | undefined>(
				(lowest, item) => (lowest === undefined || item.id < lowest ? item.id : lowest),
				undefined,
			);
			if (page.length < PAGE_SIZE || oldest === undefined || oldest === before) {
				return items;
			}
			before = oldest;
		}
	}

	#cached<Value>(key: string, lifetimeMs: number, load: () => Promise<Value>): Promise<Value> {
		const entry = this.#cache.get(key);
		if (entry && entry.expiresAt > Date.now()) {
			return entry.value as Promise<Value>;
		}
		const value = load();
		this.#cache.set(key, { expiresAt: Date.now() + lifetimeMs, value });
		// A failure must not stay cached.
		value.catch(() => this.#cache.delete(key));
		return value;
	}

	async #get<Body>(path: string, parameters: Record<string, string>): Promise<Body> {
		const url = `${BASE_URL}${path}?${new URLSearchParams(parameters)}`;
		for (let attempt = 1; ; attempt++) {
			const waitMs = this.#blockedUntil - Date.now();
			if (waitMs > 0) {
				await delay(waitMs, undefined, { signal: this.#closing.signal }).catch(() => {
					throw new TrelloError(0, `Trello request to ${path} was cancelled`);
				});
			}
			let response: Response;
			try {
				response = await fetch(url, {
					headers: { Authorization: this.#authorization, Accept: "application/json" },
					signal: AbortSignal.any([AbortSignal.timeout(REQUEST_TIMEOUT_MS), this.#closing.signal]),
				});
			} catch (error) {
				// The original error is dropped on purpose: fetch can quote header values, including the token.
				const reason = error instanceof Error ? error.name : "unknown error";
				throw new TrelloError(0, `Trello request to ${path} failed (${reason})`);
			}
			this.#readClock(response);
			if (response.status === 429 && attempt < MAXIMUM_ATTEMPTS) {
				const retryAfterSeconds = Number(response.headers.get("retry-after"));
				const backoffMs =
					retryAfterSeconds > 0 ? retryAfterSeconds * 1000 : 2000 * 2 ** (attempt - 1);
				this.#blockedUntil = Math.max(this.#blockedUntil, Date.now() + backoffMs);
				await response.body?.cancel();
				continue;
			}
			if (!response.ok) {
				await response.body?.cancel();
				throw new TrelloError(response.status, `Trello returned ${response.status} for ${path}`);
			}
			try {
				return (await response.json()) as Body;
			} catch {
				throw new TrelloError(response.status, `Trello sent an unreadable response for ${path}`);
			}
		}
	}

	#readClock(response: Response): void {
		const serverTime = Date.parse(response.headers.get("date") ?? "");
		if (!Number.isNaN(serverTime)) {
			this.clockOffsetMs = serverTime - Date.now();
		}
	}
}
