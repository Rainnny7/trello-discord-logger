/**
 * Defines and runs the /trello command.
 *
 * @author Braydon (Rainnny)
 */
import { setTimeout as delay } from "node:timers/promises";
import {
	ApplicationIntegrationType,
	type AutocompleteInteraction,
	ChannelType,
	type ChatInputCommandInteraction,
	type ContainerBuilder,
	InteractionContextType,
	MessageFlags,
	PermissionFlagsBits,
	SlashCommandBuilder,
} from "discord.js";
import type { LinkStore } from "../../storage/types.js";
import type { TrelloDirectory, TrelloReference } from "../../trello/types.js";
import { renderLinkOverview, renderLinkPicker } from "../panel/linkOverview.js";
import type { PanelController } from "../panel/panelController.js";
import { getMissingPermissions } from "../shared/channelAccess.js";
import { formatName, truncate } from "../shared/markdown.js";
import { toMessage, UserFacingError } from "../shared/messages.js";

/** Discord drops autocomplete answers after 3 seconds, so give up on Trello before that. */
const AUTOCOMPLETE_TIMEOUT_MS = 2000;

/** The /trello command as registered with Discord. */
export const trelloCommandDefinition = new SlashCommandBuilder()
	.setName("trello")
	.setDescription("Log Trello board changes in this server")
	.setContexts(InteractionContextType.Guild)
	.setIntegrationTypes(ApplicationIntegrationType.GuildInstall)
	.setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
	.addSubcommand((subcommand) =>
		subcommand
			.setName("connect")
			.setDescription("Log a Trello board's changes in a channel")
			.addStringOption((option) =>
				option
					.setName("board")
					.setDescription("The Trello board, start typing to search")
					.setRequired(true)
					.setAutocomplete(true),
			)
			.addChannelOption((option) =>
				option
					.setName("channel")
					.setDescription("Where to post changes, defaults to this channel")
					.addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement),
			),
	)
	.addSubcommand((subcommand) =>
		subcommand.setName("manage").setDescription("Change filters, pause, test or disconnect a board"),
	)
	.addSubcommand((subcommand) => subcommand.setName("list").setDescription("See every connected board"));

/** Runs the /trello subcommands and the board autocomplete. */
export class TrelloCommand {
	readonly #links: LinkStore;
	readonly #trello: TrelloDirectory;
	readonly #panels: PanelController;

	constructor(links: LinkStore, trello: TrelloDirectory, panels: PanelController) {
		this.#links = links;
		this.#trello = trello;
		this.#panels = panels;
	}

	/** Runs the chosen subcommand and shows its result privately. */
	async execute(interaction: ChatInputCommandInteraction<"cached">): Promise<void> {
		await interaction.deferReply({ flags: MessageFlags.Ephemeral });
		await interaction.editReply(toMessage(await this.#run(interaction)));
	}

	/** Suggests boards matching what has been typed. Suggests nothing if Trello is slow or failing. */
	async autocomplete(interaction: AutocompleteInteraction<"cached">): Promise<void> {
		const search = interaction.options.getFocused().trim().toLowerCase();
		const boards = await Promise.race([
			this.#trello.getBoards(),
			delay<TrelloReference[]>(AUTOCOMPLETE_TIMEOUT_MS, [], { ref: false }),
		]);
		await interaction.respond(
			boards
				.filter((board) => board.name.toLowerCase().includes(search))
				.slice(0, 25)
				.map((board) => ({
					name: truncate(board.name.trim() || "Unnamed board", 100),
					value: board.id,
				})),
		);
	}

	async #run(interaction: ChatInputCommandInteraction<"cached">): Promise<ContainerBuilder> {
		const links = this.#links.listByGuild(interaction.guildId);
		switch (interaction.options.getSubcommand()) {
			case "connect":
				return this.#connect(interaction);
			case "manage": {
				const [onlyLink] = links;
				return onlyLink && links.length === 1
					? this.#panels.openPanel(interaction.guild, onlyLink)
					: renderLinkPicker(interaction.guild, links, 0);
			}
			case "list":
				return renderLinkOverview(interaction.guild, links);
			default:
				throw new UserFacingError("I don't know that command. Try again in a few minutes.");
		}
	}

	async #connect(interaction: ChatInputCommandInteraction<"cached">): Promise<ContainerBuilder> {
		const { guild, guildId } = interaction;
		const channelId = interaction.options.getChannel("channel")?.id ?? interaction.channelId;
		const channel = guild.channels.cache.get(channelId);
		if (!channel) {
			throw new UserFacingError(
				`I can't see <#${channelId}>. Give me **View Channel** and **Send Messages** there, or choose a text or announcement channel.`,
			);
		}
		if (channel.type !== ChannelType.GuildText && channel.type !== ChannelType.GuildAnnouncement) {
			throw new UserFacingError("Choose a text or announcement channel with the **channel** option.");
		}
		const missingPermissions = getMissingPermissions(channel);
		if (missingPermissions.length > 0) {
			throw new UserFacingError(
				`I can't post in <#${channelId}>. Give me **${missingPermissions.join("** and **")}** there, then try again.`,
			);
		}

		const board = await this.#findBoard(interaction.options.getString("board", true));
		const link = this.#links.create({ guildId, channelId, boardId: board.id, boardName: board.name });
		if (link) {
			return this.#panels.openPanel(
				guild,
				link,
				`✅ Connected. New changes to **${formatName(board.name, 100)}** will be logged in <#${channelId}>.`,
			);
		}
		const existingLink = this.#links
			.listByGuild(guildId)
			.find((candidate) => candidate.boardId === board.id && candidate.channelId === channelId);
		if (!existingLink) {
			throw new UserFacingError("That board couldn't be connected. Please try again.");
		}
		return this.#panels.openPanel(
			guild,
			existingLink,
			"ℹ️ This board was already connected to that channel.",
		);
	}

	/** Resolves the submitted text, which is free text if the person ignored the suggestions. */
	async #findBoard(input: string): Promise<TrelloReference> {
		const boards = await this.#trello.getBoards().catch((error: unknown) => {
			console.warn("[discord] Could not load Trello boards:", error);
			throw new UserFacingError(
				"I couldn't reach Trello. Try again in a minute, and if it keeps happening, check the bot's Trello key and token.",
			);
		});
		const boardById = boards.find((board) => board.id === input);
		if (boardById) {
			return boardById;
		}
		const [boardByName, ...otherMatches] = boards.filter((board) => board.name.trim() === input.trim());
		if (!boardByName) {
			throw new UserFacingError(
				`I can't find a board called **${formatName(input, 100)}**. Choose one from the suggestions, and check that the bot's Trello account can see it.`,
			);
		}
		if (otherMatches.length > 0) {
			throw new UserFacingError(
				"Several boards have that name. Choose one from the suggestions instead.",
			);
		}
		return boardByName;
	}
}
