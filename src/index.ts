/**
 * Entry point: wires storage, Trello, syncing and Discord together and handles shutdown.
 *
 * @author Braydon (Rainnny)
 */
import { loadConfig } from "./config.js";
import { DiscordBot } from "./discord/discordBot.js";
import { CardMessageRepository } from "./storage/cardMessageRepository.js";
import { openDatabase } from "./storage/database.js";
import { HealthRepository } from "./storage/healthRepository.js";
import { LinkRepository } from "./storage/linkRepository.js";
import { SyncService } from "./sync/syncService.js";
import { TrelloClient, TrelloError } from "./trello/trelloClient.js";

/** Kept under the 30 seconds that docker-compose.yml allows before it kills the bot. */
const SHUTDOWN_TIMEOUT_MS = 25_000;

async function main(): Promise<void> {
	const config = loadConfig(process.env);

	const trello = new TrelloClient(config.TRELLO_API_KEY, config.TRELLO_TOKEN);
	const account = await trello.verifyCredentials().catch((error: unknown) => {
		if (error instanceof TrelloError && error.status === 401) {
			throw new Error(
				"Trello rejected the login. Check TRELLO_API_KEY and TRELLO_TOKEN in your .env file.",
			);
		}
		throw error;
	});
	console.log(`Connected to Trello as ${account.name}`);

	const database = openDatabase(config.DATABASE_PATH);
	const links = new LinkRepository(database);
	const bot = new DiscordBot({
		token: config.DISCORD_TOKEN,
		links,
		health: new HealthRepository(database),
		cardMessages: new CardMessageRepository(database),
		trello,
		allowedGuildIds: config.ALLOWED_GUILD_IDS,
		// Failing makes Docker start the bot again.
		onDisconnected: () => void shutdown(1),
	});
	const sync = new SyncService({
		database,
		links,
		trello,
		publish: bot.publish,
		pollIntervalSeconds: config.POLL_INTERVAL_SECONDS,
		groupWindowSeconds: config.GROUP_WINDOW_SECONDS,
	});

	let stopping = false;
	const shutdown = async (exitCode: number): Promise<void> => {
		if (stopping) {
			return;
		}
		stopping = true;
		console.log("Shutting down");
		// Nothing else ends the process if a request hangs after Discord disconnected.
		setTimeout(() => process.exit(exitCode), SHUTDOWN_TIMEOUT_MS).unref();
		// Sync stops first because it still needs Discord to finish its current posts.
		const syncStopped = sync.stop();
		trello.close();
		await syncStopped;
		await bot.stop();
		database.close();
		process.exit(exitCode);
	};

	await bot.start();
	sync.start();
	process.on("SIGINT", () => shutdown(0));
	process.on("SIGTERM", () => shutdown(0));
}

main().catch((error: unknown) => {
	console.error(error instanceof Error ? error.message : error);
	process.exit(1);
});
