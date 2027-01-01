/**
 * Renders Trello changes as compact Components V2 messages within Discord's size limits.
 *
 * @author Braydon (Rainnny)
 */
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, ContainerBuilder } from "discord.js";
import type { BoardEvent } from "../../trello/types.js";
import { CATEGORY_STYLES, CHANGE_EMOJIS, NEUTRAL_ACCENT_COLOR } from "../shared/categories.js";
import {
	escapeListMarker,
	formatLink,
	formatName,
	formatQuote,
	toSafeUrl,
	truncateMarkdown,
} from "../shared/markdown.js";
import { createText } from "../shared/messages.js";

/** Kept slightly under Discord's 4000, in case Discord counts some characters differently. */
const MAX_TEXT_LENGTH = 3900;

/** More changes than this stop being readable in a log channel. */
const MAX_CHANGES = 20;

/** Most checklist items listed under one change. */
const MAX_LISTED_ITEMS = 10;

/** Room for the "and N more changes" line. */
const OVERFLOW_LINE_LENGTH = 40;

/** A message ready to send. */
export interface RenderedActivity {
	container: ContainerBuilder;
	/** False when some changes had to be left out to stay within the limits. */
	isComplete: boolean;
}

/** Neighbouring changes by one person, or all changes without a known author. */
interface Section {
	actor: BoardEvent["actor"];
	changes: BoardEvent[];
}

/** Renders events about one card, or about the board itself, as a single message. Oldest first. */
export function renderActivity(events: BoardEvent[]): RenderedActivity {
	const latestEvent = events.at(-1);
	if (!latestEvent) {
		throw new Error("Cannot render an empty group of events");
	}
	const { text, isComplete } = buildText(events, latestEvent);
	const container = new ContainerBuilder()
		.setAccentColor(pickAccentColor(events, latestEvent))
		.addTextDisplayComponents(createText(text));
	const cardUrl = toSafeUrl(latestEvent.card?.url ?? null);
	if (cardUrl) {
		container.addActionRowComponents(
			new ActionRowBuilder<ButtonBuilder>().addComponents(
				new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel("Open card").setURL(cardUrl),
			),
		);
	}
	return { container, isComplete };
}

function pickAccentColor(events: BoardEvent[], latestEvent: BoardEvent): number {
	const isOneCategory = events.every((event) => event.category === latestEvent.category);
	return isOneCategory ? CATEGORY_STYLES[latestEvent.category].accentColor : NEUTRAL_ACCENT_COLOR;
}

function buildText(events: BoardEvent[], latestEvent: BoardEvent): { text: string; isComplete: boolean } {
	const header = buildHeader(events, latestEvent);
	const sections = groupIntoSections(mergeItemChanges(events));
	const changeCount = sections.reduce((total, section) => total + section.changes.length, 0);
	const budget = MAX_TEXT_LENGTH - header.length - OVERFLOW_LINE_LENGTH;

	let body = "";
	let shownCount = 0;
	let isPreviousHeaded = false;
	fill: for (const { actor, changes } of sections) {
		const name = actor ? `**${formatName(actor.name, 80)}**` : "";
		// One change reads best as a single line, so only several get the name as a heading.
		const isHeaded = actor !== null && changes.length > 1;
		const separator = isHeaded || isPreviousHeaded ? "\n\n" : "\n";
		for (const [position, change] of changes.entries()) {
			const start = position > 0 ? "\n" : `${separator}${isHeaded ? `${name}\n` : ""}`;
			const block = `${start}${describeChange(change, isHeaded ? "" : name)}`;
			if (shownCount === MAX_CHANGES || body.length + block.length > budget) {
				break fill;
			}
			body += block;
			shownCount++;
		}
		isPreviousHeaded = isHeaded;
	}

	const hiddenCount = changeCount - shownCount;
	const overflow =
		hiddenCount > 0 ? `\n-# and ${hiddenCount} more change${hiddenCount === 1 ? "" : "s"}` : "";
	return { text: `${header}${body}${overflow}`, isComplete: hiddenCount === 0 };
}

function buildHeader(events: BoardEvent[], latestEvent: BoardEvent): string {
	const { board, card, list } = latestEvent;
	// Trello forgets a deleted card's name, but an earlier change in the message may still have it.
	const name = events.findLast((event) => event.card?.url)?.card?.name ?? card?.name;
	const title = card && name ? `**${formatLink(name, card.url, 150)}**\n` : "";
	const occurredAt = Math.floor(Date.parse(latestEvent.occurredAt) / 1000);
	const context = [formatLink(board.name, board.url, 100)];
	if (list) {
		context.push(formatName(list.name, 100));
	}
	if (!Number.isNaN(occurredAt)) {
		context.push(`<t:${occurredAt}:R>`);
	}
	return `${title}-# ${context.join(" · ")}`;
}

/** Joins items added to or removed from the same checklist over several checks into one change. */
function mergeItemChanges(events: BoardEvent[]): BoardEvent[] {
	const merged: BoardEvent[] = [];
	for (const event of events) {
		const position = merged.findIndex(
			(candidate) =>
				event.items.length > 0 && candidate.items.length > 0 && candidate.summary === event.summary,
		);
		const earlier = merged[position];
		if (earlier) {
			merged[position] = { ...earlier, items: [...earlier.items, ...event.items] };
		} else {
			merged.push(event);
		}
	}
	return merged;
}

/** Keeps people's changes in order, so that conversations still read correctly, and puts the rest last. */
function groupIntoSections(changes: BoardEvent[]): Section[] {
	const sections: Section[] = [];
	for (const change of changes.filter(({ actor }) => actor !== null)) {
		const current = sections.at(-1);
		if (current?.actor?.id === change.actor?.id && current) {
			current.changes.push(change);
		} else {
			sections.push({ actor: change.actor, changes: [change] });
		}
	}
	const unattributed = changes.filter(({ actor }) => actor === null);
	return unattributed.length > 0 ? [...sections, { actor: null, changes: unattributed }] : sections;
}

/** Describes a change on one line, followed by its items or quote. The name may be empty. */
function describeChange(event: BoardEvent, name: string): string {
	const emoji = event.kind ? CHANGE_EMOJIS[event.kind] : CATEGORY_STYLES[event.category].emoji;
	const summary = truncateMarkdown(event.summary, 600);
	const sentence = event.actor ? summary : `${summary.charAt(0).toUpperCase()}${summary.slice(1)}`;
	const line = `${emoji} ${name ? `${name} ` : ""}${sentence}`;
	const quote = event.detail ? formatQuote(event.detail, 400, 5) : "";
	return `${line}${listItems(event.items)}${quote ? `\n${quote}` : ""}`;
}

function listItems(items: string[]): string {
	const names = items.slice(0, MAX_LISTED_ITEMS).map((item) => escapeListMarker(formatName(item, 150)));
	if (names.length === 0) {
		return "";
	}
	if (items.length === 1) {
		return `: ${names[0]}`;
	}
	const hiddenCount = items.length - names.length;
	const overflow = hiddenCount > 0 ? `\n- and ${hiddenCount} more` : "";
	return `:\n${names.map((name) => `- ${name}`).join("\n")}${overflow}`;
}
