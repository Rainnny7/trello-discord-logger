/**
 * Loads and validates settings from environment variables, so a bad .env fails at startup with a clear message.
 *
 * @author Braydon (Rainnny)
 */
import { z } from "zod";

const required = (name: string) =>
	z
		.string({ error: `${name} is missing` })
		.trim()
		.min(1, `${name} is empty`);

/** Compose passes unset optional values as empty strings, which should mean "use the default". */
const seconds = (name: string, minimum: number, maximum: number, fallback: number) =>
	z.preprocess(
		(value) => (value === "" ? undefined : value),
		z.coerce
			.number({ error: `${name} must be a number` })
			.int(`${name} must be a whole number`)
			.min(minimum, `${name} must be at least ${minimum}`)
			.max(maximum, `${name} must be at most ${maximum}`)
			.default(fallback),
	);

/** Anything malformed is an error, because reading it as "no limit" would let every server in. */
const serverIds = (name: string) =>
	z
		.string()
		.default("")
		.transform((value) => (value.trim() === "" ? [] : value.split(",").map((id) => id.trim())))
		.refine((ids) => ids.every((id) => /^\d{17,20}$/.test(id)), {
			error: `${name} must be Discord server IDs separated by commas`,
		});

const environmentSchema = z.object({
	DISCORD_TOKEN: required("DISCORD_TOKEN"),
	TRELLO_API_KEY: required("TRELLO_API_KEY"),
	TRELLO_TOKEN: required("TRELLO_TOKEN"),
	POLL_INTERVAL_SECONDS: seconds("POLL_INTERVAL_SECONDS", 5, 3600, 15),
	GROUP_WINDOW_SECONDS: seconds("GROUP_WINDOW_SECONDS", 0, 300, 10),
	ALLOWED_GUILD_IDS: serverIds("ALLOWED_GUILD_IDS"),
	DATABASE_PATH: z.string().min(1).default("data/bot.db"),
});

/** Validated bot settings, keyed by environment variable name. */
export type Config = z.infer<typeof environmentSchema>;

/** Reads settings from the environment. Throws an error listing every problem, without echoing any secret. */
export function loadConfig(environment: NodeJS.ProcessEnv): Config {
	const result = environmentSchema.safeParse(environment);
	if (!result.success) {
		const problems = result.error.issues.map((issue) => `  - ${issue.message}`).join("\n");
		throw new Error(`Invalid configuration. Check your .env file:\n${problems}`);
	}
	return result.data;
}
