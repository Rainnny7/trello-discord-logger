/**
 * Tests paging, rate limiting and shutdown of the Trello client against a stubbed fetch.
 *
 * @author Braydon (Rainnny)
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TrelloClient } from "../src/trello/trelloClient.js";

const fetchStub = vi.fn<(url: string, options: RequestInit) => Promise<Response>>();
let client: TrelloClient;

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.stubGlobal("fetch", fetchStub.mockReset());
	client = new TrelloClient("key", "token");
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

const toId = (position: number) => String(position).padStart(24, "0");
const rateLimited = (retryAfter: string) =>
	new Response("", { status: 429, headers: { "retry-after": retryAfter } });

describe("TrelloClient", () => {
	it("reads every page of actions and returns them oldest first", async () => {
		// Newest first, as Trello sends them.
		const actions = Array.from({ length: 2300 }, (_, i) => ({ id: toId(2300 - i) }));
		fetchStub.mockImplementation(async (url) => {
			const before = new URL(url).searchParams.get("before");
			const remaining = actions.filter((action) => before === null || action.id < before);
			return Response.json(remaining.slice(0, 1000));
		});
		const result = await client.getActions("board1", toId(0));
		expect(result.map((action) => action.id)).toEqual(actions.map((action) => action.id).reverse());
		const pages = fetchStub.mock.calls.map(([url]) => new URL(url).searchParams);
		expect(pages.map((page) => page.get("before"))).toEqual([null, toId(1301), toId(301)]);
		expect(pages.every((page) => page.get("since") === toId(0))).toBe(true);
	});

	it("waits as long as Trello asks after a 429, holding back other requests too", async () => {
		vi.useRealTimers();
		const startedAt = Date.now();
		const requestedAfter: number[] = [];
		fetchStub.mockImplementation(async () => {
			requestedAfter.push(Date.now() - startedAt);
			return requestedAfter.length === 1 ? rateLimited("0.2") : Response.json([]);
		});
		const first = client.getCurrentLabels("board1");
		await vi.waitFor(() => expect(requestedAfter).toHaveLength(1));
		await new Promise((resolve) => setTimeout(resolve, 20));
		await Promise.all([first, client.getCurrentLabels("board2")]);
		expect(requestedAfter).toHaveLength(3);
		expect(Math.min(...requestedAfter.slice(1))).toBeGreaterThanOrEqual(190);
	});

	it("gives up after repeated 429s", async () => {
		vi.useRealTimers();
		fetchStub.mockImplementation(async () => rateLimited("0.01"));
		await expect(client.getCurrentLabels("board1")).rejects.toMatchObject({ status: 429 });
		expect(fetchStub).toHaveBeenCalledTimes(4);
	});

	it("ends a rate limit wait when closed", async () => {
		fetchStub.mockImplementation(async () => rateLimited("3600"));
		const request = client.getCurrentLabels("board1");
		const outcome = expect(request).rejects.toThrow(/cancelled/);
		await vi.waitFor(() => expect(fetchStub).toHaveBeenCalled());
		await new Promise((resolve) => setTimeout(resolve, 20));
		client.close();
		await outcome;
		expect(fetchStub).toHaveBeenCalledTimes(1);
	});

	it("always reads current labels afresh, while the list for panels is cached", async () => {
		fetchStub.mockImplementation(async () => Response.json([{ id: "a", name: "A", color: null }]));
		await client.getLabels("board1");
		await client.getLabels("board1");
		expect(fetchStub).toHaveBeenCalledTimes(1);
		await client.getCurrentLabels("board1");
		expect(fetchStub).toHaveBeenCalledTimes(2);
	});
});
