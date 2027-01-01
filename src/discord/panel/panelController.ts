/**
 * Handles every button and select in the bot's panels.
 *
 * @author Braydon (Rainnny)
 */
import {
	type ButtonInteraction,
	type ChannelSelectMenuInteraction,
	ComponentType,
	type ContainerBuilder,
	type Guild,
	type StringSelectMenuInteraction,
} from "discord.js";
import type { BoardLink, HealthStore, LinkFilters, LinkStore } from "../../storage/types.js";
import { type BoardEvent, EVENT_CATEGORIES, type TrelloDirectory } from "../../trello/types.js";
import type { ActivityPublisher } from "../activity/activityPublisher.js";
import { getMissingPermissions, requireLogChannel } from "../shared/channelAccess.js";
import { describeStatus } from "../shared/linkStatus.js";
import { formatName } from "../shared/markdown.js";
import { createNotice, toMessage, UserFacingError } from "../shared/messages.js";
import {
	LINK_PICKER_ID,
	type PanelPages,
	type PanelRequest,
	parsePanelId,
	parsePickerPageId,
} from "./customId.js";
import { renderLinkPicker } from "./linkOverview.js";
import { renderMovePanel } from "./movePanel.js";
import { mergeSelection } from "./paging.js";
import { findMissingIds, renderDisconnectConfirmation, renderSettingsPanel } from "./settingsPanel.js";

/** A panel interaction from a server the bot is in. */
export type PanelInteraction =
	| ButtonInteraction<"cached">
	| StringSelectMenuInteraction<"cached">
	| ChannelSelectMenuInteraction<"cached">;

const FIRST_PAGES: PanelPages = { lists: 0, labels: 0 };

/** Opens settings panels and applies what people do in them. Holds no state of its own. */
export class PanelController {
	readonly #links: LinkStore;
	readonly #health: HealthStore;
	readonly #trello: TrelloDirectory;
	readonly #publisher: ActivityPublisher;

	constructor(
		links: LinkStore,
		health: HealthStore,
		trello: TrelloDirectory,
		publisher: ActivityPublisher,
	) {
		this.#links = links;
		this.#health = health;
		this.#trello = trello;
		this.#publisher = publisher;
	}

	/** Renders the settings panel for a link, with fresh lists and labels from Trello. */
	async openPanel(
		guild: Guild,
		link: BoardLink,
		notice: string | null = null,
		pages: PanelPages = FIRST_PAGES,
	): Promise<ContainerBuilder> {
		const [lists, labels] = await Promise.allSettled([
			this.#trello.getLists(link.boardId),
			this.#trello.getLabels(link.boardId),
		]);
		for (const result of [lists, labels]) {
			if (result.status === "rejected") {
				console.warn(`[discord] Could not load filters for board ${link.boardId}:`, result.reason);
			}
		}
		// Another change may have been saved while Trello was loading, and the newest one must be shown.
		const currentLink = this.#links.get(link.guildId, link.id) ?? link;
		return renderSettingsPanel({
			link: currentLink,
			status: describeStatus(guild, currentLink, this.#health.get(link.guildId, link.id)),
			// Pausing and disconnecting must still work while Trello is down.
			lists: lists.status === "fulfilled" ? lists.value : null,
			labels: labels.status === "fulfilled" ? labels.value : null,
			pages,
			notice,
		});
	}

	/** Applies a button press or selection, then updates the panel in place. */
	async handle(interaction: PanelInteraction): Promise<void> {
		await interaction.deferUpdate();
		const container = await this.#respond(interaction);
		if (container) {
			await interaction.editReply(toMessage(container));
		}
	}

	async #respond(interaction: PanelInteraction): Promise<ContainerBuilder | null> {
		const { guild, customId } = interaction;
		const pickerPage = parsePickerPageId(customId);
		if (pickerPage !== null) {
			return renderLinkPicker(
				guild,
				this.#links.listByGuild(guild.id),
				this.#health.listByGuild(guild.id),
				pickerPage,
			);
		}
		if (customId === LINK_PICKER_ID && interaction.isStringSelectMenu()) {
			const link = this.#links.get(guild.id, Number(interaction.values[0]));
			return link ? this.openPanel(guild, link) : renderLinkGone();
		}
		const request = parsePanelId(customId);
		return request ? this.#applyRequest(interaction, request) : null;
	}

	async #applyRequest(interaction: PanelInteraction, request: PanelRequest): Promise<ContainerBuilder> {
		const { guild } = interaction;
		const { action, linkId, pages } = request;
		// Scoped by server, so an id from another server finds nothing.
		const link = this.#links.get(guild.id, linkId);
		if (!link) {
			return renderLinkGone();
		}

		switch (action) {
			case "show":
				return this.openPanel(guild, link, null, pages);
			case "categories":
			case "lists":
			case "labels":
				return this.#save(guild, link, readFilterChange(interaction, action, link), pages);
			case "clear-missing":
				return this.#save(guild, link, await this.#withoutMissing(link), pages);
			case "pause":
				return this.#save(guild, link, { paused: true }, pages);
			case "resume":
				return this.#save(guild, link, { paused: false }, pages);
			case "test":
				return this.openPanel(guild, link, await this.#sendTest(interaction, link), pages);
			case "move":
				return renderMovePanel(link, pages);
			case "move-to":
				return this.#move(interaction, link, pages);
			case "disconnect":
				return renderDisconnectConfirmation(link, pages);
			case "disconnect-confirm":
				this.#links.remove(guild.id, link.id);
				return createNotice(
					"success",
					`✅ Disconnected **${formatName(link.boardName, 100)}** from <#${link.channelId}>.`,
				);
		}
	}

	async #save(
		guild: Guild,
		link: BoardLink,
		changes: Partial<LinkFilters & { paused: boolean }>,
		pages: PanelPages,
	): Promise<ContainerBuilder> {
		const updatedLink = this.#links.update(guild.id, link.id, changes);
		return updatedLink ? this.openPanel(guild, updatedLink, null, pages) : renderLinkGone();
	}

	async #move(
		interaction: PanelInteraction,
		link: BoardLink,
		pages: PanelPages,
	): Promise<ContainerBuilder> {
		const { guild } = interaction;
		const channelId = interaction.isChannelSelectMenu() ? interaction.values[0] : undefined;
		if (channelId === undefined) {
			return renderMovePanel(link, pages);
		}
		if (channelId === link.channelId) {
			return this.openPanel(guild, link, `ℹ️ This board already posts to <#${channelId}>.`, pages);
		}
		requireLogChannel(guild, channelId);
		const move = this.#links.move(guild.id, link.id, channelId);
		switch (move.result) {
			case "moved":
				return this.openPanel(
					guild,
					move.link,
					`✅ Moved. Changes will now be logged in <#${channelId}>.`,
					pages,
				);
			case "conflict":
				return this.openPanel(
					guild,
					link,
					`❌ Not moved. Another connection already logs this board in <#${channelId}>.`,
					pages,
				);
			case "missing":
				return renderLinkGone();
		}
	}

	async #withoutMissing(link: BoardLink): Promise<Partial<LinkFilters>> {
		const [lists, labels] = await Promise.all([
			this.#trello.getLists(link.boardId),
			this.#trello.getLabels(link.boardId),
		]).catch((error: unknown) => {
			console.warn(`[discord] Could not check filters for board ${link.boardId}:`, error);
			throw new UserFacingError(
				"I couldn't reach Trello, so nothing was cleared. Try again in a minute.",
			);
		});
		// Trello may have taken a while, so start from what is saved now rather than before the request.
		const currentLink = this.#links.get(link.guildId, link.id) ?? link;
		const missingIds = new Set([
			...findMissingIds(currentLink.listIds, lists),
			...findMissingIds(currentLink.labelIds, labels),
		]);
		return {
			listIds: currentLink.listIds.filter((id) => !missingIds.has(id)),
			labelIds: currentLink.labelIds.filter((id) => !missingIds.has(id)),
		};
	}

	async #sendTest(interaction: PanelInteraction, link: BoardLink): Promise<string> {
		const channel = interaction.guild.channels.cache.get(link.channelId);
		const missingPermissions = channel ? getMissingPermissions(channel) : [];
		if (missingPermissions.length > 0) {
			return `❌ I can't post in <#${link.channelId}>. Give me **${missingPermissions.join("** and **")}** there.`;
		}
		const { failure } = await this.#publisher.deliver(link, [createTestEvent(interaction, link)]);
		if (failure !== null) {
			console.warn(`[discord] Test message to channel ${link.channelId} failed: ${failure}`);
			return `❌ The test message couldn't be posted: ${formatName(failure, 200)}`;
		}
		return `✅ Test message sent to <#${link.channelId}>.`;
	}
}

function readFilterChange(
	interaction: PanelInteraction,
	action: "categories" | "lists" | "labels",
	link: BoardLink,
): Partial<LinkFilters> {
	if (!interaction.isStringSelectMenu()) {
		return {};
	}
	const { values, component } = interaction;
	if (action === "categories") {
		return { categories: EVENT_CATEGORIES.filter((category) => values.includes(category)) };
	}
	// What the person saw, not Trello's current lists, which may have shifted between pages since.
	const offeredIds =
		component.type === ComponentType.StringSelect ? component.options.map((option) => option.value) : [];
	return action === "lists"
		? { listIds: mergeSelection(link.listIds, offeredIds, values) }
		: { labelIds: mergeSelection(link.labelIds, offeredIds, values) };
}

/** A sample event, so a test shows exactly how real activity will look. */
function createTestEvent(interaction: PanelInteraction, link: BoardLink): BoardEvent {
	return {
		id: `test-${interaction.id}`,
		category: "cards",
		kind: null,
		board: { id: link.boardId, name: link.boardName, url: "" },
		card: null,
		list: null,
		actor: { id: interaction.user.id, name: interaction.member.displayName },
		summary: "sent a test message. Changes to this board will look like this.",
		items: [],
		detail: null,
		occurredAt: new Date().toISOString(),
		listIds: [],
		labelIds: [],
	};
}

function renderLinkGone(): ContainerBuilder {
	return createNotice(
		"error",
		"This connection no longer exists. Use **/trello list** to see the current ones.",
	);
}
