/**
 * Splits long choices into pages that fit a Discord select menu.
 *
 * @author Braydon (Rainnny)
 */
import { ActionRowBuilder, ButtonBuilder, ButtonStyle } from "discord.js";

/** The most options Discord allows in one select menu. */
export const PAGE_SIZE = 25;

/** One page of items. */
export interface Page<Item> {
	items: Item[];
	/** Zero-based and always valid, even if the requested page no longer exists. */
	index: number;
	count: number;
}

/** Returns the requested page, or the nearest one that exists. */
export function getPage<Item>(items: Item[], requestedIndex: number): Page<Item> {
	const count = Math.max(1, Math.ceil(items.length / PAGE_SIZE));
	const index = Math.min(Math.max(requestedIndex, 0), count - 1);
	return { items: items.slice(index * PAGE_SIZE, (index + 1) * PAGE_SIZE), index, count };
}

/** Applies the choices made on one page, keeping selections that the page did not offer. */
export function mergeSelection(savedIds: string[], offeredIds: string[], chosenIds: string[]): string[] {
	const offered = new Set(offeredIds);
	return [...savedIds.filter((id) => !offered.has(id)), ...chosenIds];
}

/** Builds previous and next buttons. Ids may point outside the range, but those buttons are disabled. */
export function createPageButtons(
	page: Page<unknown>,
	buildId: (pageIndex: number) => string,
): ActionRowBuilder<ButtonBuilder> {
	return new ActionRowBuilder<ButtonBuilder>().addComponents(
		new ButtonBuilder()
			.setCustomId(buildId(page.index - 1))
			.setLabel("Previous")
			.setStyle(ButtonStyle.Secondary)
			.setDisabled(page.index === 0),
		new ButtonBuilder()
			.setCustomId(buildId(page.index + 1))
			.setLabel("Next")
			.setStyle(ButtonStyle.Secondary)
			.setDisabled(page.index === page.count - 1),
	);
}
