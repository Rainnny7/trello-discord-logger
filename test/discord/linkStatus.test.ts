/**
 * Tests how a link's health is described.
 *
 * @author Braydon (Rainnny)
 */
import { describe, expect, it } from "vitest";
import { describeStatus, summariseStatus } from "../../src/discord/shared/linkStatus.js";
import type { LinkHealth } from "../../src/storage/types.js";
import { createGuild, createLink } from "./fixtures.js";

const guild = createGuild("guild1", { channel1: {}, blocked: { permissions: [] } });
const healthy: LinkHealth = {
	lastCheckedAt: 1_000_000,
	readProblem: null,
	deliveryProblem: null,
	queuedCount: 0,
};
const readProblem = { message: "Trello could not be reached", since: 2_000_000 };
const deliveryProblem = { message: "The bot cannot see the channel", since: 3_000_000 };

describe("describeStatus", () => {
	it("shows the last check and waiting changes of a working link", () => {
		expect(describeStatus(guild, createLink(), { ...healthy, queuedCount: 1 })).toBe(
			"🟢 Active\n-# Last successful check <t:1000:R> · 1 change waiting to post",
		);
		expect(describeStatus(guild, createLink(), { ...healthy, lastCheckedAt: null })).toContain(
			"No successful check yet · nothing waiting",
		);
	});

	it("shows every problem and its start instead of Active", () => {
		expect(describeStatus(guild, createLink(), { ...healthy, readProblem, deliveryProblem })).toBe(
			"⚠️ The bot cannot see the channel · since <t:3000:f>\n⚠️ Trello could not be reached · since <t:2000:f>\n-# Last successful check <t:1000:R> · nothing waiting to post",
		);
	});

	it("notices a channel problem before any post has failed", () => {
		const blockedLink = createLink({ channelId: "blocked" });
		expect(describeStatus(guild, blockedLink, healthy)).toMatch(
			/^⚠️ Can't post, missing View Channel and Send Messages\n-#/,
		);
		expect(describeStatus(guild, blockedLink, { ...healthy, deliveryProblem })).toMatch(
			/^⚠️ Can't post, missing View Channel and Send Messages · since <t:3000:f>\n-#/,
		);
		expect(summariseStatus(guild, createLink({ channelId: "deleted" }), healthy)).toBe(
			"⚠️ I can't find this channel",
		);
	});

	it("ignores another link's board problem while paused", () => {
		const pausedLink = createLink({ paused: true });
		expect(describeStatus(guild, pausedLink, { ...healthy, readProblem })).toBe("⏸️ Paused");
		expect(summariseStatus(guild, pausedLink, { ...healthy, readProblem })).toBe("⏸️ Paused");
	});
});
