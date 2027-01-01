/**
 * Checks who sent each interaction, passes it to its handler and reports failures.
 *
 * @author Braydon (Rainnny)
 */
import { type Interaction, PermissionFlagsBits, type RepliableInteraction } from "discord.js";
import { type TrelloCommand, trelloCommandDefinition } from "./command/trelloCommand.js";
import type { PanelController } from "./panel/panelController.js";
import { createNotice, toEphemeralMessage, toMessage, UserFacingError } from "./shared/messages.js";
import type { ServerAllowlist } from "./shared/serverAllowlist.js";

/** Routes Discord interactions. */
export class InteractionRouter {
	readonly #command: TrelloCommand;
	readonly #panels: PanelController;
	readonly #allowlist: ServerAllowlist;

	constructor(command: TrelloCommand, panels: PanelController, allowlist: ServerAllowlist) {
		this.#command = command;
		this.#panels = panels;
		this.#allowlist = allowlist;
	}

	/** Handles any interaction. Never throws. */
	async handle(interaction: Interaction): Promise<void> {
		try {
			await this.#route(interaction);
		} catch (error) {
			if (!(error instanceof UserFacingError)) {
				console.error("[discord] An interaction failed:", error);
			}
			await reportFailure(interaction, error);
		}
	}

	async #route(interaction: Interaction): Promise<void> {
		// Checked on every interaction, because a panel can outlive the permission of whoever opened it.
		if (!interaction.inCachedGuild()) {
			throw new UserFacingError("Add me to this server with the full invite link first.");
		}
		if (!this.#allowlist.allows(interaction.guildId)) {
			throw new UserFacingError("The person hosting me hasn't allowed me to work in this server.");
		}
		if (!interaction.memberPermissions.has(PermissionFlagsBits.ManageGuild)) {
			throw new UserFacingError("You need the **Manage Server** permission to do that.");
		}
		if (interaction.isAutocomplete()) {
			await this.#command.autocomplete(interaction);
		} else if (
			interaction.isChatInputCommand() &&
			interaction.commandName === trelloCommandDefinition.name
		) {
			await this.#command.execute(interaction);
		} else if (
			interaction.isButton() ||
			interaction.isStringSelectMenu() ||
			interaction.isChannelSelectMenu()
		) {
			await this.#panels.handle(interaction);
		}
	}
}

async function reportFailure(interaction: Interaction, error: unknown): Promise<void> {
	try {
		if (interaction.isAutocomplete()) {
			if (!interaction.responded) {
				await interaction.respond([]);
			}
		} else if (interaction.isRepliable()) {
			await replyWithFailure(interaction, error);
		}
	} catch (replyError) {
		// Usually an expired interaction, where there is nobody left to tell.
		console.warn("[discord] Could not report a failed interaction:", replyError);
	}
}

async function replyWithFailure(interaction: RepliableInteraction, error: unknown): Promise<void> {
	const text =
		error instanceof UserFacingError
			? error.message
			: "Something went wrong. Please try again in a minute.";
	const notice = createNotice("error", `❌ ${text}`);
	if (!interaction.deferred && !interaction.replied) {
		await interaction.reply(toEphemeralMessage(notice));
	} else if (interaction.isMessageComponent()) {
		// A follow-up leaves the panel itself in place.
		await interaction.followUp(toEphemeralMessage(notice));
	} else {
		await interaction.editReply(toMessage(notice));
	}
}
