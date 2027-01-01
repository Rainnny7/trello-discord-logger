/**
 * Tests select paging and the settings panel's limits.
 *
 * @author Braydon (Rainnny)
 */
import { describe, expect, it } from "vitest";
import { buildPanelId, parsePanelId } from "../../src/discord/panel/customId.js";
import { getPage, mergeSelection } from "../../src/discord/panel/paging.js";
import { renderSettingsPanel } from "../../src/discord/panel/settingsPanel.js";
import { createLink, inspectComponents } from "./fixtures.js";

const lists = Array.from({ length: 60 }, (_, position) => ({
	id: `list${position}`,
	name: `List ${position}`,
}));

describe("select paging", () => {
	it("keeps selections from other pages and ids that no longer exist", () => {
		const offeredIds = getPage(lists, 1).items.map((list) => list.id);
		const merged = mergeSelection(["list0", "list30", "list59", "deleted"], offeredIds, ["list31"]);
		expect(merged).toEqual(["list0", "list59", "deleted", "list31"]);
	});

	it("clamps pages that no longer exist", () => {
		expect(getPage(lists, 9)).toMatchObject({ index: 2, count: 3 });
		expect(getPage([], -1)).toMatchObject({ index: 0, count: 1, items: [] });
	});

	it("round-trips custom ids", () => {
		const pages = { lists: 2, labels: -1 };
		expect(parsePanelId(buildPanelId("clear-missing", 7, pages))).toEqual({
			action: "clear-missing",
			linkId: 7,
			pages,
		});
		expect(parsePanelId("trello:unknown:7:0:0")).toBeNull();
	});
});

describe("renderSettingsPanel", () => {
	it("fits the component limit with unique ids in its fullest state", () => {
		const labels = lists.map((list) => ({ id: list.id, name: "", color: "green_dark" }));
		const panel = renderSettingsPanel({
			link: createLink({ listIds: ["deleted"] }),
			status: "🟢 Active",
			lists,
			labels,
			pages: { lists: 0, labels: 0 },
			notice: "Saved",
		}).toJSON();
		const serialised = JSON.stringify(panel);
		const customIds = [...serialised.matchAll(/"custom_id":"([^"]+)"/g)].map((match) => match[1]);
		expect(inspectComponents(panel).count).toBeLessThanOrEqual(40);
		expect(new Set(customIds).size).toBe(customIds.length);
		expect(serialised).toContain("Unnamed (green dark)");
		expect(serialised).toContain("Clear missing");
	});

	it("accepts long names made of emoji", () => {
		const name = `a${"👩‍🚀🏷️😀".repeat(60)}`;
		const panel = renderSettingsPanel({
			link: createLink({ boardName: name }),
			status: "🟢 Active",
			lists: [{ id: "list1", name }],
			labels: [{ id: "label1", name, color: "red" }],
			pages: { lists: 0, labels: 0 },
			notice: null,
		}).toJSON();
		// JSON.stringify writes half an emoji as an escape.
		expect(JSON.stringify(panel)).not.toMatch(/\\ud[89a-f]/);
	});

	it("still offers the basic controls when Trello is unavailable", () => {
		const panel = renderSettingsPanel({
			link: createLink({ listIds: ["list1"] }),
			status: "🟢 Active",
			lists: null,
			labels: [],
			pages: { lists: 0, labels: 0 },
			notice: null,
		}).toJSON();
		const serialised = JSON.stringify(panel);
		expect(serialised).toContain("Couldn't load lists");
		expect(serialised).toContain("Disconnect");
		expect(serialised).not.toContain("Clear missing");
	});
});
