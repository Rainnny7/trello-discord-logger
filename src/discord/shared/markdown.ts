/**
 * Makes untrusted Trello text safe to place inside Discord markdown.
 *
 * @author Braydon (Rainnny)
 */

/** Longest URL placed in a message, so that links cannot eat the character budget. */
const MAX_URL_LENGTH = 300;

const URL_PATTERN = /(https?:\/\/[^\s<>()[\]\\|]+)/;

/** Returns the start of a text without cutting a character that takes two UTF-16 units in half. */
function cut(text: string, length: number): string {
	return /[\uD800-\uDBFF]/.test(text.charAt(length - 1))
		? text.slice(0, length - 1)
		: text.slice(0, length);
}

/** Shortens text to a number of UTF-16 units, which is how discord.js measures it. Most emoji take two or more. */
export function truncate(text: string, maxLength: number): string {
	return text.length <= maxLength ? text : `${cut(text, maxLength - 1).trimEnd()}…`;
}

/** Escapes inline markdown, mentions, timestamps and automatic links. */
function escapeInline(text: string): string {
	return text.replace(/[\\*_~`|<>[\]()#@]|:(?=\/\/)/g, "\\$&");
}

/** Stops an already escaped line from turning into a list. */
export function escapeListMarker(line: string): string {
	return line.replace(/^([-+])/, "\\$1").replace(/^(\d+)\./, "$1\\.");
}

/** Shortens and escapes a one-line name, such as a card, board or person. */
export function formatName(name: string, maxLength: number): string {
	const singleLine = name.replace(/\s+/g, " ").trim();
	return escapeInline(truncate(singleLine || "Unnamed", maxLength));
}

/** Returns a URL that is safe inside a masked link or button, or null if it is unusable. */
export function toSafeUrl(url: string | null): string | null {
	if (!url || !URL.canParse(url)) {
		return null;
	}
	const parsedUrl = new URL(url);
	// A closing bracket would end a masked link early.
	const safeUrl = parsedUrl.href.replaceAll("(", "%28").replaceAll(")", "%29");
	const isWebUrl = parsedUrl.protocol === "https:" || parsedUrl.protocol === "http:";
	return isWebUrl && safeUrl.length <= MAX_URL_LENGTH ? safeUrl : null;
}

/** Links a name to a URL, or returns the plain name when the URL is missing or unusable. */
export function formatLink(name: string, url: string | null, maxLength: number): string {
	const safeUrl = toSafeUrl(url);
	const safeName = formatName(name, maxLength);
	return safeUrl ? `[${safeName}](${safeUrl})` : safeName;
}

/** Turns raw user text into a short block quote. Web addresses stay clickable. */
export function formatQuote(text: string, maxLength: number, maxLines: number): string {
	const lines = text
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter((line) => line.length > 0);
	const hasHiddenLines = lines.length > maxLines;
	const excerpt = truncate(lines.slice(0, maxLines).join("\n"), maxLength);
	if (!excerpt) {
		return "";
	}
	const quotedLines = excerpt.split("\n").map((line) => {
		const escapedLine = line
			.split(URL_PATTERN)
			// Splitting on a capture group puts the URLs at odd positions. Escaping those would break them.
			.map((part, position) => (position % 2 === 1 ? part : escapeInline(part)))
			.join("");
		return `> ${escapeListMarker(escapedLine)}`;
	});
	const quote = quotedLines.join("\n");
	return hasHiddenLines && !quote.endsWith("…") ? `${quote} …` : quote;
}

/** Shortens text that is already markdown, without leaving a dangling escape or open bold marker. */
export function truncateMarkdown(markdown: string, maxLength: number): string {
	const singleLine = markdown.replace(/\s*\n\s*/g, " ").trim();
	if (singleLine.length <= maxLength) {
		return singleLine;
	}
	let shortened = cut(singleLine, maxLength - 3);
	const trailingBackslashes = shortened.match(/\\+$/)?.[0].length ?? 0;
	if (trailingBackslashes % 2 === 1) {
		shortened = shortened.slice(0, -1);
	}
	const withoutEscapes = shortened.replace(/\\./g, "");
	// The cut may have landed between the two asterisks of a marker.
	if (/(^|[^*])\*$/.test(withoutEscapes)) {
		shortened = shortened.slice(0, -1);
	}
	const boldMarkers = shortened.replace(/\\./g, "").match(/\*\*/g)?.length ?? 0;
	return `${shortened}…${boldMarkers % 2 === 1 ? "**" : ""}`;
}
