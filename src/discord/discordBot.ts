/**
 * Connects the bot to Discord and wires up its commands, panels and activity messages.
 *
 * @author Braydon (Rainnny)
 */
import { Client, Events, GatewayIntentBits, OAuth2Scopes } from "discord.js";
import type { CardMessageRepository } from "../storage/cardMessageRepository.js";
import type { LinkStore } from "../storage/types.js";
import type { EventPublisher } from "../sync/types.js";
import type { TrelloDirectory } from "../trello/types.js";
import { ActivityPublisher } from "./activity/activityPublisher.js";
import { TrelloCommand, trelloCommandDefinition } from "./command/trelloCommand.js";
import { InteractionRouter } from "./interactionRouter.js";
import { PanelController } from "./panel/panelController.js";
import { REQUIRED_PERMISSIONS } from "./shared/channelAccess.js";

/** What the bot needs to run. */
export interface DiscordBotOptions {
	token: string;
	links: LinkStore;
	cardMessages: CardMessageRepository;
	trello: TrelloDirectory;
}

/** The Discord side of the logger. */
export class DiscordBot {
	readonly #token: string;
	readonly #client = new Client({ intents: [GatewayIntentBits.Guilds] });
	readonly #publisher: ActivityPublisher;

	constructor({ token, links, cardMessages, trello }: DiscordBotOptions) {
		this.#token = token;
		this.#publisher = new ActivityPublisher(this.#client, cardMessages);
		const panels = new PanelController(links, trello, this.#publisher);
		const router = new InteractionRouter(new TrelloCommand(links, trello, panels), panels);

		this.#client.on(Events.InteractionCreate, (interaction) => router.handle(interaction));
		this.#client.on(Events.ChannelDelete, (channel) => links.removeByChannel(channel.id));
		// Outages emit GuildUnavailable instead, so this only fires when the bot has really left.
		this.#client.on(Events.GuildDelete, (guild) => links.removeByGuild(guild.id));
		this.#client.on(Events.Error, (error) => console.error("[discord] Client error:", error));
	}

	/** Logs in, registers commands and logs an invite link. Resolves once the bot is usable. */
	async start(): Promise<void> {
		const ready = new Promise<Client<true>>((resolve) => {
			this.#client.once(Events.ClientReady, resolve);
		});
		await this.#client.login(this.#token);
		const client = await ready;
		await client.application.commands.set([trelloCommandDefinition]);

		const inviteUrl = client.generateInvite({
			scopes: [OAuth2Scopes.Bot, OAuth2Scopes.ApplicationsCommands],
			permissions: REQUIRED_PERMISSIONS,
		});
		console.log(`[discord] Logged in as ${client.user.tag}`);
		console.log(`[discord] Invite the bot to a server: ${inviteUrl}`);
	}

	/** Disconnects from Discord. */
	async stop(): Promise<void> {
		await this.#client.destroy();
	}

	/** Posts a group of Trello events to a link's channel. Never throws. */
	publish: EventPublisher = (link, events) => this.#publisher.publish(link, events);
}
