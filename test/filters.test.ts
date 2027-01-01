/**
 * Tests per-link event filtering.
 *
 * @author Braydon (Rainnny)
 */
import { describe, expect, it } from "vitest";
import { matchesFilters } from "../src/sync/filters.js";
import { EVENT_CATEGORIES } from "../src/trello/types.js";
import { boardEvent } from "./fixtures.js";

const everything = { categories: [...EVENT_CATEGORIES], listIds: [], labelIds: [] };

describe("matchesFilters", () => {
	it("filters by category", () => {
		expect(matchesFilters(everything, boardEvent("1"))).toBe(true);
		expect(matchesFilters({ ...everything, categories: ["moves"] }, boardEvent("1"))).toBe(false);
	});

	it("requires both list and label filters to intersect", () => {
		const filters = { ...everything, listIds: ["todo"], labelIds: ["bug"] };
		expect(matchesFilters(filters, boardEvent("1", { listIds: ["todo"], labelIds: ["bug"] }))).toBe(true);
		expect(matchesFilters(filters, boardEvent("1", { listIds: ["todo"] }))).toBe(false);
		expect(matchesFilters(filters, boardEvent("1", { labelIds: ["bug"] }))).toBe(false);
	});

	it("lets board-wide events pass a list filter, and a label filter only for its own label", () => {
		for (const category of ["board", "labels"] as const) {
			const event = boardEvent("1", { category, card: null });
			expect(matchesFilters({ ...everything, listIds: ["todo"] }, event)).toBe(true);
			expect(matchesFilters({ ...everything, labelIds: ["bug"] }, event)).toBe(false);
		}
		const deleted = boardEvent("1", { category: "labels", card: null, labelIds: ["bug"] });
		expect(matchesFilters({ ...everything, labelIds: ["bug"] }, deleted)).toBe(true);
	});

	it("applies list filters to events about a list", () => {
		const event = boardEvent("1", { category: "lists", card: null, listIds: ["done"] });
		expect(matchesFilters({ ...everything, listIds: ["done"] }, event)).toBe(true);
		expect(matchesFilters({ ...everything, listIds: ["todo"] }, event)).toBe(false);
	});
});
