/**
 * Connects the bot to Discord and wires up its commands, panels and activity messages.
 *
 * @author Braydon (Rainnny)
 */
import { Client, Events, GatewayCloseCodes, GatewayIntentBits, type Guild, OAuth2Scopes } from "discord.js";
import type { CardMessageRepository } from "../storage/cardMessageRepository.js";
import type { HealthStore, LinkStore } from "../storage/types.js";
import type { EventPublisher } from "../sync/types.js";
import type { TrelloDirectory } from "../trello/types.js";
import { ActivityPublisher } from "./activity/activityPublisher.js";
import { TrelloCommand, trelloCommandDefinition } from "./command/trelloCommand.js";
import { InteractionRouter } from "./interactionRouter.js";
import { PanelController } from "./panel/panelController.js";
import { REQUIRED_PERMISSIONS } from "./shared/channelAccess.js";
import { ServerAllowlist } from "./shared/serverAllowlist.js";

/** What the bot needs to run. */
export interface DiscordBotOptions {
	token: string;
	links: LinkStore;
	health: HealthStore;
	cardMessages: CardMessageRepository;
	trello: TrelloDirectory;
	/** Servers the bot works in, or empty for all of them. */
	allowedGuildIds: string[];
	/** Called when Discord has ended the connection for good, so only a new process can get it back. */
	onDisconnected: () => void;
}

/** The Discord side of the logger. */
export class DiscordBot {
	readonly #token: string;
	readonly #client = new Client({ intents: [GatewayIntentBits.Guilds] });
	readonly #publisher: ActivityPublisher;
	readonly #allowlist: ServerAllowlist;

	constructor(options: DiscordBotOptions) {
		const { links, health, trello } = options;
		this.#token = options.token;
		this.#allowlist = new ServerAllowlist(options.allowedGuildIds);
		this.#publisher = new ActivityPublisher(this.#client, options.cardMessages, this.#allowlist);
		const panels = new PanelController(links, health, trello, this.#publisher);
		const command = new TrelloCommand(links, health, trello, panels);
		const router = new InteractionRouter(command, panels, this.#allowlist);

		this.#client.on(Events.InteractionCreate, (interaction) => router.handle(interaction));
		this.#client.on(Events.ChannelDelete, (channel) => links.removeByChannel(channel.id));
		// Outages emit GuildUnavailable instead, so this only fires when the bot has really left.
		this.#client.on(Events.GuildDelete, (guild) => links.removeByGuild(guild.id));
		this.#client.on(Events.GuildCreate, (guild) => this.#warnIfNotAllowed(guild));
		// Ordinary drops emit ShardReconnecting instead, so this only fires when discord.js has given up.
		this.#client.on(Events.ShardDisconnect, ({ code }) => {
			const reason = GatewayCloseCodes[code] ?? "unknown reason";
			console.error(`[discord] Disconnected for good: ${reason} (${code})`);
			options.onDisconnected();
		});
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
		// Login only provides part of the application, without whether it is public.
		const application = await client.application.fetch();

		const inviteUrl = client.generateInvite({
			scopes: [OAuth2Scopes.Bot, OAuth2Scopes.ApplicationsCommands],
			permissions: REQUIRED_PERMISSIONS,
		});
		console.log(`[discord] Logged in as ${client.user.tag}`);
		console.log(`[discord] Invite the bot to a server: ${inviteUrl}`);
		if (application.botPublic) {
			const risk = this.#allowlist.isRestricted ? "" : " and connect your Trello boards";
			console.warn(
				`[discord] This bot is public, so anyone can add it to their server${risk}. Turn off Public Bot in the Discord Developer Portal.`,
			);
		}
		for (const guild of client.guilds.cache.values()) {
			this.#warnIfNotAllowed(guild);
		}
	}

	/** The bot stays, because leaving would delete the server's links if the setting has a mistake. */
	#warnIfNotAllowed(guild: Guild): void {
		if (!this.#allowlist.allows(guild.id)) {
			console.warn(
				`[discord] Ignoring server ${guild.name} (${guild.id}), which is not in ALLOWED_GUILD_IDS`,
			);
		}
	}

	/** Disconnects from Discord. */
	async stop(): Promise<void> {
		await this.#client.destroy();
	}

	/** Posts a group of Trello events to a link's channel. Never throws. */
	publish: EventPublisher = (link, events) => this.#publisher.publish(link, events);
}
