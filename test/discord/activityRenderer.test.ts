/**
 * Tests the layout, escaping and size limits of activity messages.
 *
 * @author Braydon (Rainnny)
 */
import { describe, expect, it } from "vitest";
import { renderActivity } from "../../src/discord/activity/activityRenderer.js";
import { CATEGORY_STYLES, NEUTRAL_ACCENT_COLOR } from "../../src/discord/shared/categories.js";
import { createEvent, inspectComponents } from "./fixtures.js";

const getText = (...events: ReturnType<typeof createEvent>[]) =>
	inspectComponents(renderActivity(events).container.toJSON()).text;
const getJson = (...events: ReturnType<typeof createEvent>[]) => renderActivity(events).container.toJSON();

const CONTEXT = "-# [Survival](https://trello.com/b/abc) · TODO · <t:1798761600:R>";
const surroundings = {
	board: { id: "board1", name: "Survival", url: "https://trello.com/b/abc" },
	card: { id: "card1", name: "Add PvE", url: "https://trello.com/c/xyz" },
	list: { id: "todo", name: "TODO" },
	actor: { id: "member1", name: "Braydon" },
};
const addedItems = (...items: string[]) =>
	createEvent({
		...surroundings,
		category: "checklists",
		actor: null,
		summary: "Added to **Checklist**",
		items,
	});

describe("renderActivity", () => {
	it("renders a burst as one card with unattributed changes last", () => {
		const text = getText(
			createEvent({ ...surroundings, category: "cards", kind: "created", summary: "created the card" }),
			addedItems("Mobs", "1. Bosses"),
			createEvent({ ...surroundings, category: "members", summary: "added **Yoav**" }),
			createEvent({
				...surroundings,
				category: "checklists",
				summary: "added the checklist **Checklist**",
			}),
			addedItems("Loot"),
		);
		expect(text).toBe(
			[
				"**[Add PvE](https://trello.com/c/xyz)**",
				CONTEXT,
				"",
				"**Braydon**",
				"🆕 created the card",
				"👥 added **Yoav**",
				"☑️ added the checklist **Checklist**",
				"",
				"☑️ Added to **Checklist**:",
				"- Mobs",
				"- 1\\. Bosses",
				"- Loot",
			].join("\n"),
		);
	});

	it("keeps single changes to one line, with their quote", () => {
		const archived = createEvent({
			...surroundings,
			category: "cards",
			kind: "archived",
			summary: "archived the card",
		});
		expect(getText(archived)).toBe(
			`**[Add PvE](https://trello.com/c/xyz)**\n${CONTEXT}\n📦 **Braydon** archived the card`,
		);
		const comment = createEvent({
			...surroundings,
			category: "comments",
			summary: "commented",
			detail: "Looks good\n\nShip it",
		});
		expect(getText(comment)).toBe(
			`**[Add PvE](https://trello.com/c/xyz)**\n${CONTEXT}\n💬 **Braydon** commented\n> Looks good\n> Ship it`,
		);
		expect(getJson(comment).accent_color).toBe(CATEGORY_STYLES.comments.accentColor);
		expect(getJson(comment, archived).accent_color).toBe(NEUTRAL_ACCENT_COLOR);
		expect(getText(addedItems("Mobs"))).toContain("\n☑️ Added to **Checklist**: Mobs");
	});

	it("keeps several people's changes in order", () => {
		const say = (name: string, detail: string) =>
			createEvent({ category: "comments", actor: { id: name, name }, summary: "commented", detail });
		expect(getText(say("A", "one"), say("B", "two"), say("A", "three"))).toContain(
			"\n💬 **A** commented\n> one\n💬 **B** commented\n> two\n💬 **A** commented\n> three",
		);
	});

	it("starts sentences without an author with a capital letter", () => {
		expect(getText(createEvent({ actor: null }))).toContain("\n➡️ Moved from");
	});

	it("shows skipped changes as one line", () => {
		const notice = createEvent({
			...surroundings,
			category: "board",
			kind: "skipped",
			card: null,
			list: null,
			actor: null,
			summary: "12 older changes skipped",
		});
		expect(getText(notice)).toBe(
			"-# [Survival](https://trello.com/b/abc) · <t:1798761600:R>\n⏭️ 12 older changes skipped",
		);
	});

	it("caps listed items", () => {
		const text = getText(addedItems(...Array.from({ length: 13 }, (_, i) => `item ${i}`)));
		expect(text).toContain("- item 9\n- and 3 more");
	});

	it("offers a button only when the card can be opened", () => {
		expect(JSON.stringify(getJson(createEvent()))).toContain('"url":"https://trello.com/c/xyz"');
		const deleted = createEvent({ card: { id: "card1", name: "Card #7", url: null } });
		expect(getJson(createEvent(), deleted).components).toHaveLength(1);
		expect(getText(createEvent(), deleted)).toMatch(/^\*\*Fix login\*\*\n/);
		const boardChange = createEvent({ card: null });
		expect(getJson(boardChange).components).toHaveLength(1);
		expect(getText(boardChange)).toMatch(/^-# \[Roadmap\][^\n]+\n➡️ \*\*Alice\*\* moved/);
	});

	it("escapes names and details but keeps the summary and web addresses", () => {
		const text = getText(
			createEvent({
				card: {
					id: "card1",
					name: "a](https://evil.example) **b**",
					url: "https://trello.com/c/x(1)",
				},
				actor: { id: "a", name: "<@123>\n# hi" },
				detail: "# title\n- item\n||x|| https://example.com/a_b_c @everyone",
			}),
		);
		expect(text).toContain(
			"**[a\\]\\(https\\://evil.example\\) \\*\\*b\\*\\*](https://trello.com/c/x%281%29)**",
		);
		expect(text).toContain("**\\<\\@123\\> \\# hi** moved from **To Do** to **Done**");
		expect(text).toContain(
			"> \\# title\n> \\- item\n> \\|\\|x\\|\\| https://example.com/a_b_c \\@everyone",
		);
	});

	it("stays within limits for oversized single and grouped events", () => {
		const hugeEvent = createEvent({
			card: { id: "card1", name: "*".repeat(5000), url: `https://trello.com/c/${"x".repeat(270)}` },
			board: { id: "board1", name: "_".repeat(5000), url: `https://trello.com/b/${"x".repeat(270)}` },
			actor: { id: "a", name: "`".repeat(5000) },
			summary: `renamed to **${"y".repeat(5000)}**`,
			detail: "*".repeat(5000),
		});
		const single = inspectComponents(getJson(hugeEvent));
		const grouped = inspectComponents(getJson(...Array(200).fill(hugeEvent)));
		expect(single.text.length).toBeLessThanOrEqual(4000);
		expect(single.text).toContain("…**");
		expect(grouped.text.length).toBeLessThanOrEqual(4000);
		expect(grouped.count).toBeLessThanOrEqual(40);
		const shownCount = grouped.text.match(/renamed to/g)?.length ?? 0;
		expect(shownCount).toBeGreaterThan(0);
		expect(grouped.text).toContain(`and ${200 - shownCount} more changes`);
		expect(renderActivity(Array(200).fill(hugeEvent)).isComplete).toBe(false);
		expect(renderActivity([hugeEvent]).isComplete).toBe(true);
	});
});
