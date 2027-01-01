/**
 * Renders a server's links, as an overview or as a picker for the settings panel.
 *
 * @author Braydon (Rainnny)
 */
import {
	ActionRowBuilder,
	ContainerBuilder,
	type Guild,
	StringSelectMenuBuilder,
	StringSelectMenuOptionBuilder,
} from "discord.js";
import type { BoardLink, LinkFilters, LinkHealth } from "../../storage/types.js";
import { EVENT_CATEGORIES } from "../../trello/types.js";
import { CATEGORY_STYLES, NEUTRAL_ACCENT_COLOR } from "../shared/categories.js";
import { describeStatus, summariseStatus } from "../shared/linkStatus.js";
import { formatName, truncate } from "../shared/markdown.js";
import { createNotice, createText } from "../shared/messages.js";
import { buildPickerPageId, LINK_PICKER_ID } from "./customId.js";
import { createPageButtons, getPage } from "./paging.js";

/** Leaves room for the heading and the "and N more" line under Discord's 4000. */
const MAX_OVERVIEW_LENGTH = 3700;

/** Summarises a link's filters in a few words. */
export function describeFilters(filters: LinkFilters): string {
	const names = EVENT_CATEGORIES.filter((category) => filters.categories.includes(category)).map(
		(category) => CATEGORY_STYLES[category].name,
	);
	const parts = [names.length === EVENT_CATEGORIES.length ? "All changes" : summariseNames(names)];
	if (filters.listIds.length > 0) {
		parts.push(`${filters.listIds.length} list${filters.listIds.length === 1 ? "" : "s"}`);
	}
	if (filters.labelIds.length > 0) {
		parts.push(`${filters.labelIds.length} label${filters.labelIds.length === 1 ? "" : "s"}`);
	}
	return parts.join(" · ");
}

function summariseNames(names: string[]): string {
	const hiddenCount = names.length - 3;
	return hiddenCount > 0 ? `${names.slice(0, 3).join(", ")} and ${hiddenCount} more` : names.join(", ");
}

/** Renders every link with its channel, health and filters, as far as the message limit allows. */
export function renderLinkOverview(
	guild: Guild,
	links: BoardLink[],
	health: Map<number, LinkHealth>,
): ContainerBuilder {
	if (links.length === 0) {
		return renderNoLinks();
	}
	let entries = "";
	let shownCount = 0;
	for (const link of links) {
		const entry = `\n\n**${formatName(link.boardName, 100)}** → <#${link.channelId}>\n${describeStatus(guild, link, health.get(link.id) ?? null)}\n-# ${describeFilters(link)}`;
		if (entries.length + entry.length > MAX_OVERVIEW_LENGTH) {
			break;
		}
		entries += entry;
		shownCount++;
	}
	const hiddenCount = links.length - shownCount;
	const overflow = hiddenCount > 0 ? `\n\n-# and ${hiddenCount} more, see /trello manage` : "";
	return createNotice("info", `### Connected boards (${links.length})${entries}${overflow}`);
}

/** Renders a select for choosing which link to manage. */
export function renderLinkPicker(
	guild: Guild,
	links: BoardLink[],
	health: Map<number, LinkHealth>,
	requestedPage: number,
): ContainerBuilder {
	if (links.length === 0) {
		return renderNoLinks();
	}
	const page = getPage(links, requestedPage);
	const position = page.count > 1 ? `\n-# Page ${page.index + 1} of ${page.count}` : "";
	const options = page.items.map((link) => {
		const status = summariseStatus(guild, link, health.get(link.id) ?? null);
		const channelName = guild.channels.cache.get(link.channelId)?.name ?? "unknown channel";
		return new StringSelectMenuOptionBuilder()
			.setValue(String(link.id))
			.setLabel(truncate(link.boardName.trim() || "Unnamed board", 100))
			.setDescription(truncate(`#${truncate(channelName, 40)} · ${status}`, 100));
	});
	const container = new ContainerBuilder()
		.setAccentColor(NEUTRAL_ACCENT_COLOR)
		.addTextDisplayComponents(
			createText(`### Manage a board\nChoose which connection to change.${position}`),
		)
		.addActionRowComponents(
			new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
				new StringSelectMenuBuilder()
					.setCustomId(LINK_PICKER_ID)
					.setPlaceholder("Choose a board")
					.addOptions(options),
			),
		);
	if (page.count > 1) {
		container.addActionRowComponents(createPageButtons(page, buildPickerPageId));
	}
	return container;
}

function renderNoLinks(): ContainerBuilder {
	return createNotice(
		"info",
		"### No boards connected yet\nUse **/trello connect** to log a board in a channel.",
	);
}
