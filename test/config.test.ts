/**
 * Tests reading settings from the environment.
 *
 * @author Braydon (Rainnny)
 */
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";

const required = { DISCORD_TOKEN: "discord", TRELLO_API_KEY: "key", TRELLO_TOKEN: "secret" };
const SERVER_ID = "123456789012345678";

describe("loadConfig", () => {
	it("uses the defaults for missing and empty optional settings", () => {
		const defaults = { POLL_INTERVAL_SECONDS: 15, GROUP_WINDOW_SECONDS: 10, ALLOWED_GUILD_IDS: [] };
		expect(loadConfig(required)).toMatchObject(defaults);
		expect(
			loadConfig({
				...required,
				POLL_INTERVAL_SECONDS: "",
				GROUP_WINDOW_SECONDS: "",
				ALLOWED_GUILD_IDS: " ",
			}),
		).toMatchObject(defaults);
	});

	it("lists every problem without the values", () => {
		const load = () =>
			loadConfig({ TRELLO_TOKEN: "secret", DISCORD_TOKEN: " ", POLL_INTERVAL_SECONDS: "1" });
		expect(load).toThrow(/DISCORD_TOKEN is empty.*TRELLO_API_KEY is missing.*at least 5/s);
		expect(load).not.toThrow(/secret/);
	});

	it("reads several server ids", () => {
		const { ALLOWED_GUILD_IDS } = loadConfig({
			...required,
			ALLOWED_GUILD_IDS: `${SERVER_ID}, 223456789012345678`,
		});
		expect(ALLOWED_GUILD_IDS).toEqual([SERVER_ID, "223456789012345678"]);
	});

	it.each([",", "my server", `${SERVER_ID},`, `${SERVER_ID} 223456789012345678`])(
		"rejects %j instead of allowing every server",
		(value) => {
			expect(() => loadConfig({ ...required, ALLOWED_GUILD_IDS: value })).toThrow(
				"ALLOWED_GUILD_IDS must be",
			);
		},
	);
});
