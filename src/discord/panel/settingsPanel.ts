/**
 * Renders the settings panel for one link, and its disconnect confirmation.
 *
 * @author Braydon (Rainnny)
 */
import {
	ActionRowBuilder,
	ButtonBuilder,
	ButtonStyle,
	ContainerBuilder,
	SeparatorBuilder,
	StringSelectMenuBuilder,
	StringSelectMenuOptionBuilder,
} from "discord.js";
import type { BoardLink } from "../../storage/types.js";
import { EVENT_CATEGORIES, type TrelloLabel, type TrelloReference } from "../../trello/types.js";
import { CATEGORY_STYLES, NEUTRAL_ACCENT_COLOR } from "../shared/categories.js";
import { formatName, truncate } from "../shared/markdown.js";
import { createNotice, createText } from "../shared/messages.js";
import { buildPanelId, buildPickerPageId, type PanelPages } from "./customId.js";
import { createPageButtons, getPage } from "./paging.js";

const LABEL_EMOJIS: Record<string, string> = {
	green: "🟩",
	lime: "🟩",
	yellow: "🟨",
	orange: "🟧",
	red: "🟥",
	pink: "🟪",
	purple: "🟪",
	blue: "🟦",
	sky: "🟦",
	black: "⬛",
};

/** Everything the panel shows. Lists or labels are null when Trello could not be reached. */
export interface SettingsPanelView {
	link: BoardLink;
	/** The link's health, as markdown. */
	status: string;
	lists: TrelloReference[] | null;
	labels: TrelloLabel[] | null;
	pages: PanelPages;
	/** Result of the last action, shown at the top. */
	notice: string | null;
}

/** Returns saved ids that Trello no longer has. Unknown (null) items count as present. */
export function findMissingIds(savedIds: string[], items: TrelloReference[] | null): string[] {
	if (!items) {
		return [];
	}
	const existingIds = new Set(items.map((item) => item.id));
	return savedIds.filter((id) => !existingIds.has(id));
}

/** Names a label, falling back to its colour because Trello allows unnamed labels. */
export function describeLabel(label: TrelloLabel): string {
	if (label.name.trim()) {
		return label.name;
	}
	return label.color ? `Unnamed (${label.color.replaceAll("_", " ")})` : "Unnamed (no colour)";
}

/** Renders the settings panel. */
export function renderSettingsPanel(view: SettingsPanelView): ContainerBuilder {
	const { link, lists, labels } = view;
	const listPage = getPage(lists ?? [], view.pages.lists);
	const labelPage = getPage(labels ?? [], view.pages.labels);
	const pages: PanelPages = { lists: listPage.index, labels: labelPage.index };

	const container = new ContainerBuilder().setAccentColor(NEUTRAL_ACCENT_COLOR);
	if (view.notice) {
		container.addTextDisplayComponents(createText(view.notice));
	}
	container
		.addTextDisplayComponents(
			createText(
				`### ${formatName(link.boardName, 100)}\nChannel: <#${link.channelId}>\n${view.status}\n-# Changes save straight away. With no lists or labels selected, all of them are logged.`,
			),
		)
		.addSeparatorComponents(new SeparatorBuilder())
		.addTextDisplayComponents(createText("**Changes to log**"))
		.addActionRowComponents(createCategoryRow(link, pages));

	addFilter(container, {
		title: "Lists",
		action: "lists",
		link,
		savedIds: link.listIds,
		page: listPage,
		pages,
		isLoaded: lists !== null,
		describeOption: (list) => ({ name: list.name.trim() || "Unnamed list", emoji: null }),
		buildPageId: (pageIndex) => buildPanelId("show", link.id, { ...pages, lists: pageIndex }),
	});
	addFilter(container, {
		title: "Labels",
		action: "labels",
		link,
		savedIds: link.labelIds,
		page: labelPage,
		pages,
		isLoaded: labels !== null,
		describeOption: (label) => ({
			name: describeLabel(label),
			emoji: LABEL_EMOJIS[label.color?.split("_")[0] ?? ""] ?? "⬜",
		}),
		buildPageId: (pageIndex) => buildPanelId("show", link.id, { ...pages, labels: pageIndex }),
	});

	const missingCount =
		findMissingIds(link.listIds, lists).length + findMissingIds(link.labelIds, labels).length;
	if (missingCount > 0) {
		container
			.addTextDisplayComponents(
				createText(
					`⚠️ ${missingCount} selected ${missingCount === 1 ? "list or label is" : "lists or labels are"} no longer on the board. If nothing else is selected, clearing will log everything.`,
				),
			)
			.addActionRowComponents(
				createButtonRow(
					new ButtonBuilder()
						.setCustomId(buildPanelId("clear-missing", link.id, pages))
						.setLabel("Clear missing")
						.setStyle(ButtonStyle.Secondary),
				),
			);
	}

	container.addSeparatorComponents(new SeparatorBuilder()).addActionRowComponents(
		createButtonRow(
			new ButtonBuilder()
				.setCustomId(buildPanelId(link.paused ? "resume" : "pause", link.id, pages))
				.setLabel(link.paused ? "Resume" : "Pause")
				.setStyle(link.paused ? ButtonStyle.Success : ButtonStyle.Secondary),
			new ButtonBuilder()
				.setCustomId(buildPanelId("test", link.id, pages))
				.setLabel("Send test message")
				.setStyle(ButtonStyle.Primary),
			new ButtonBuilder()
				.setCustomId(buildPanelId("move", link.id, pages))
				.setLabel("Move")
				.setStyle(ButtonStyle.Secondary),
			new ButtonBuilder()
				.setCustomId(buildPanelId("disconnect", link.id, pages))
				.setLabel("Disconnect")
				.setStyle(ButtonStyle.Danger),
		),
	);
	return container.addActionRowComponents(
		createButtonRow(
			new ButtonBuilder()
				.setCustomId(buildPickerPageId(0))
				.setLabel("Back to all boards")
				.setStyle(ButtonStyle.Secondary),
		),
	);
}

/** Asks for confirmation before a link and its settings are deleted. */
export function renderDisconnectConfirmation(link: BoardLink, pages: PanelPages): ContainerBuilder {
	return createNotice(
		"error",
		`### Disconnect ${formatName(link.boardName, 100)}?\nChanges will stop being logged in <#${link.channelId}> and these settings will be deleted. Messages already posted stay.`,
	).addActionRowComponents(
		createButtonRow(
			new ButtonBuilder()
				.setCustomId(buildPanelId("disconnect-confirm", link.id, pages))
				.setLabel("Disconnect")
				.setStyle(ButtonStyle.Danger),
			new ButtonBuilder()
				.setCustomId(buildPanelId("show", link.id, pages))
				.setLabel("Cancel")
				.setStyle(ButtonStyle.Secondary),
		),
	);
}

function createButtonRow(...buttons: ButtonBuilder[]): ActionRowBuilder<ButtonBuilder> {
	return new ActionRowBuilder<ButtonBuilder>().addComponents(...buttons);
}

function createCategoryRow(link: BoardLink, pages: PanelPages): ActionRowBuilder<StringSelectMenuBuilder> {
	const options = EVENT_CATEGORIES.map((category) => {
		const style = CATEGORY_STYLES[category];
		return new StringSelectMenuOptionBuilder()
			.setValue(category)
			.setLabel(style.name)
			.setDescription(style.description)
			.setEmoji({ name: style.emoji })
			.setDefault(link.categories.includes(category));
	});
	return new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
		new StringSelectMenuBuilder()
			.setCustomId(buildPanelId("categories", link.id, pages))
			.setPlaceholder("Choose at least one")
			// Logging nothing is what Pause is for.
			.setMinValues(1)
			.setMaxValues(options.length)
			.addOptions(options),
	);
}

interface FilterOptions<Item extends TrelloReference> {
	title: "Lists" | "Labels";
	action: "lists" | "labels";
	link: BoardLink;
	savedIds: string[];
	page: ReturnType<typeof getPage<Item>>;
	pages: PanelPages;
	isLoaded: boolean;
	describeOption: (item: Item) => { name: string; emoji: string | null };
	buildPageId: (pageIndex: number) => string;
}

function addFilter<Item extends TrelloReference>(
	container: ContainerBuilder,
	filter: FilterOptions<Item>,
): void {
	const { title, page, savedIds } = filter;
	const noun = title.toLowerCase();
	if (!filter.isLoaded) {
		container.addTextDisplayComponents(
			createText(
				`**${title}**\n⚠️ Couldn't load ${noun} from Trello. Your saved choices are safe, try again soon.`,
			),
		);
		return;
	}
	if (page.items.length === 0) {
		container.addTextDisplayComponents(createText(`**${title}**\n-# This board has no ${noun}.`));
		return;
	}

	const selected = savedIds.length > 0 ? `${savedIds.length} selected` : `all ${noun}`;
	const position = page.count > 1 ? ` · page ${page.index + 1} of ${page.count}` : "";
	const options = page.items.map((item) => {
		const { name, emoji } = filter.describeOption(item);
		const option = new StringSelectMenuOptionBuilder()
			.setValue(item.id)
			.setLabel(truncate(name, 100))
			.setDefault(savedIds.includes(item.id));
		return emoji ? option.setEmoji({ name: emoji }) : option;
	});
	container
		.addTextDisplayComponents(createText(`**${title}** · ${selected}${position}`))
		.addActionRowComponents(
			new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
				new StringSelectMenuBuilder()
					.setCustomId(buildPanelId(filter.action, filter.link.id, filter.pages))
					.setPlaceholder(savedIds.length > 0 ? "None selected on this page" : `All ${noun}`)
					.setMinValues(0)
					.setMaxValues(options.length)
					.addOptions(options),
			),
		);
	if (page.count > 1) {
		container.addActionRowComponents(createPageButtons(page, filter.buildPageId));
	}
}
