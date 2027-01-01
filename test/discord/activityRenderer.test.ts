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
	inspectComponents(renderActivity(events, true).toJSON()).text;

describe("renderActivity", () => {
	it("renders a single event with a quote", () => {
		const event = createEvent({
			category: "comments",
			summary: "commented",
			detail: "Looks good\n\nShip it",
		});
		expect(getText(event)).toBe(
			"**[Fix login](https://trello.com/c/xyz)**\n**Alice** commented\n> Looks good\n> Ship it\n-# [Roadmap](https://trello.com/b/abc) · <t:1798761600:R>",
		);
		expect(renderActivity([event], true).toJSON().accent_color).toBe(
			CATEGORY_STYLES.comments.accentColor,
		);
	});

	it("handles missing cards, card links and usable avatars", () => {
		expect(getText(createEvent({ card: null }))).toMatch(/^\*\*Alice\*\* moved/);
		expect(getText(createEvent({ card: { id: "card1", name: "Gone", url: null } }))).toMatch(
			/^\*\*Gone\*\*\n/,
		);
		const render = (avatarUrl: string) =>
			JSON.stringify(
				renderActivity([createEvent({ actor: { id: "a", name: "A", avatarUrl } })], true).toJSON(),
			);
		expect(render("not a url")).not.toContain("media");
		expect(render("https://example.com/a.png")).toContain("media");
	});

	it("escapes names and details but keeps the summary and web addresses", () => {
		const text = getText(
			createEvent({
				card: {
					id: "card1",
					name: "a](https://evil.example) **b**",
					url: "https://trello.com/c/x(1)",
				},
				actor: { id: "a", name: "<@123>\n# hi", avatarUrl: null },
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

	it("groups changes on one line each with a neutral accent for mixed categories", () => {
		const events = [createEvent(), createEvent({ category: "labels", summary: "added label **Bug**" })];
		expect(getText(...events)).toContain(
			"**Alice** made 2 changes\n- moved from **To Do** to **Done**\n- added label **Bug**\n-# [Roadmap]",
		);
		expect(renderActivity(events, true).toJSON().accent_color).toBe(NEUTRAL_ACCENT_COLOR);
	});

	it("stays within limits for oversized single and grouped events", () => {
		const hugeEvent = createEvent({
			card: { id: "card1", name: "*".repeat(5000), url: `https://trello.com/c/${"x".repeat(270)}` },
			board: { id: "board1", name: "_".repeat(5000), url: `https://trello.com/b/${"x".repeat(270)}` },
			actor: { id: "a", name: "`".repeat(5000), avatarUrl: "https://example.com/a.png" },
			summary: `renamed to **${"y".repeat(5000)}**`,
			detail: "*".repeat(5000),
		});
		const single = inspectComponents(renderActivity([hugeEvent], true).toJSON());
		const grouped = inspectComponents(renderActivity(Array(200).fill(hugeEvent), true).toJSON());
		expect(single.text.length).toBeLessThanOrEqual(4000);
		expect(single.text).toContain("…**");
		expect(grouped.text.length).toBeLessThanOrEqual(4000);
		expect(grouped.count).toBeLessThanOrEqual(40);
		const shownCount = grouped.text.match(/\n- /g)?.length ?? 0;
		expect(shownCount).toBeGreaterThan(0);
		expect(grouped.text).toContain(`and ${200 - shownCount} more changes`);
	});
});
