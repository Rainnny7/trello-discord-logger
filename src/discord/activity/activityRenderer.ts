/**
 * Renders Trello changes as compact Components V2 messages within Discord's size limits.
 *
 * @author Braydon (Rainnny)
 */
import { ContainerBuilder, SectionBuilder, ThumbnailBuilder } from "discord.js";
import type { BoardEvent } from "../../trello/types.js";
import { CATEGORY_STYLES, NEUTRAL_ACCENT_COLOR } from "../shared/categories.js";
import { formatLink, formatName, formatQuote, toSafeUrl, truncateMarkdown } from "../shared/markdown.js";
import { createText } from "../shared/messages.js";

/** Kept slightly under Discord's 4000, in case Discord counts some characters differently. */
const MAX_TEXT_LENGTH = 3900;

/** More lines than this stop being readable in a log channel. */
const MAX_GROUPED_CHANGES = 20;

/** Room for the "and N more changes" line. */
const OVERFLOW_LINE_LENGTH = 40;

/** Renders one event, or several by the same person on the same card, as a single message. */
export function renderActivity(events: BoardEvent[], includeAvatar: boolean): ContainerBuilder {
	const latestEvent = events.at(-1);
	if (!latestEvent) {
		throw new Error("Cannot render an empty group of events");
	}
	const text = createText(buildText(events, latestEvent));
	const container = new ContainerBuilder().setAccentColor(pickAccentColor(events, latestEvent));
	const avatarUrl = includeAvatar ? toSafeUrl(latestEvent.actor.avatarUrl) : null;
	if (!avatarUrl) {
		return container.addTextDisplayComponents(text);
	}
	return container.addSectionComponents(
		new SectionBuilder()
			.addTextDisplayComponents(text)
			.setThumbnailAccessory(new ThumbnailBuilder().setURL(avatarUrl)),
	);
}

function pickAccentColor(events: BoardEvent[], latestEvent: BoardEvent): number {
	const isOneCategory = events.every((event) => event.category === latestEvent.category);
	return isOneCategory ? CATEGORY_STYLES[latestEvent.category].accentColor : NEUTRAL_ACCENT_COLOR;
}

function buildText(events: BoardEvent[], latestEvent: BoardEvent): string {
	const { actor, board, card } = latestEvent;
	const cardLine = card ? `**${formatLink(card.name, card.url, 150)}**\n` : "";
	const actorName = `**${formatName(actor.name, 80)}**`;
	const occurredAt = Math.floor(Date.parse(latestEvent.occurredAt) / 1000);
	const time = Number.isNaN(occurredAt) ? "" : ` · <t:${occurredAt}:R>`;
	const footer = `\n-# ${formatLink(board.name, board.url, 100)}${time}`;

	if (events.length === 1) {
		return `${cardLine}${actorName} ${describeChange(latestEvent, 1200, 500, 6)}${footer}`;
	}

	const header = `${cardLine}${actorName} made ${events.length} changes`;
	const budget = MAX_TEXT_LENGTH - header.length - footer.length - OVERFLOW_LINE_LENGTH;
	let changes = "";
	let shownCount = 0;
	for (const event of events.slice(0, MAX_GROUPED_CHANGES)) {
		const change = `\n- ${describeChange(event, 300, 150, 2)}`;
		if (changes.length + change.length > budget) {
			break;
		}
		changes += change;
		shownCount++;
	}
	const hiddenCount = events.length - shownCount;
	const overflow =
		hiddenCount > 0 ? `\n-# and ${hiddenCount} more change${hiddenCount === 1 ? "" : "s"}` : "";
	return `${header}${changes}${overflow}${footer}`;
}

function describeChange(
	event: BoardEvent,
	maxSummaryLength: number,
	maxDetailLength: number,
	maxDetailLines: number,
): string {
	const summary = truncateMarkdown(event.summary, maxSummaryLength);
	const quote = event.detail ? formatQuote(event.detail, maxDetailLength, maxDetailLines) : "";
	return quote ? `${summary}\n${quote}` : summary;
}
