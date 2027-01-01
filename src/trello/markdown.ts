/**
 * Makes user-written Trello text safe to put inside Discord markdown.
 *
 * @author Braydon (Rainnny)
 */

// Keeps one absurdly long name from pushing a Discord message over its size limit.
const MAXIMUM_NAME_LENGTH = 200;

/** Escapes markdown, flattens line breaks and defuses mentions in a user-provided name. */
export function escapeMarkdown(text: string): string {
	const flattened = text.replace(/\s+/g, " ").trim();
	const shortened =
		flattened.length > MAXIMUM_NAME_LENGTH
			? `${flattened.slice(0, MAXIMUM_NAME_LENGTH - 1)}…`
			: flattened;
	// A zero-width space after "@" stops @everyone, @here and <@id> from pinging anyone.
	return shortened.replace(/[\\*_~`|[\]()<>#]/g, "\\$&").replaceAll("@", "@\u200b");
}
