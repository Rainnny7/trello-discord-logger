/**
 * Entry point: wires storage, Trello, syncing and Discord together and handles shutdown.
 *
 * @author Braydon (Rainnny)
 */
import { loadConfig } from "./config.js";
import { DiscordBot } from "./discord/discordBot.js";
import { CardMessageRepository } from "./storage/cardMessageRepository.js";
import { openDatabase } from "./storage/database.js";
import { LinkRepository } from "./storage/linkRepository.js";
import { SyncService } from "./sync/syncService.js";
import { TrelloClient, TrelloError } from "./trello/trelloClient.js";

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
		cardMessages: new CardMessageRepository(database),
		trello,
	});
	const sync = new SyncService({
		database,
		links,
		trello,
		publish: bot.publish,
		pollIntervalSeconds: config.POLL_INTERVAL_SECONDS,
		groupWindowSeconds: config.GROUP_WINDOW_SECONDS,
	});

	await bot.start();
	sync.start();

	let stopping = false;
	const shutdown = async (): Promise<void> => {
		if (stopping) {
			return;
		}
		stopping = true;
		console.log("Shutting down");
		// Sync stops first because it still needs Discord to finish its current posts.
		const syncStopped = sync.stop();
		trello.close();
		await syncStopped;
		await bot.stop();
		database.close();
		process.exit(0);
	};
	process.on("SIGINT", shutdown);
	process.on("SIGTERM", shutdown);
}

main().catch((error: unknown) => {
	console.error(error instanceof Error ? error.message : error);
	process.exit(1);
});
