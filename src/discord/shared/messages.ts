/**
 * Building blocks shared by every Components V2 message the bot sends.
 *
 * @author Braydon (Rainnny)
 */
import { ContainerBuilder, MessageFlags, TextDisplayBuilder } from "discord.js";
import { NEUTRAL_ACCENT_COLOR } from "./categories.js";

const TONE_COLORS = {
	info: NEUTRAL_ACCENT_COLOR,
	success: 0x4bce97,
	error: 0xf87168,
};

/** An expected failure whose message is written for the person using the command. */
export class UserFacingError extends Error {}

/** Wraps a container as message options that never ping anyone. */
export function toMessage(container: ContainerBuilder) {
	return {
		components: [container],
		flags: MessageFlags.IsComponentsV2 as const,
		allowedMentions: { parse: [] },
	};
}

/** Same as toMessage, but only visible to the person who ran the command. */
export function toEphemeralMessage(container: ContainerBuilder) {
	return {
		...toMessage(container),
		flags: [MessageFlags.IsComponentsV2, MessageFlags.Ephemeral] as const,
	};
}

/** Builds a text block. */
export function createText(content: string): TextDisplayBuilder {
	return new TextDisplayBuilder().setContent(content);
}

/** Builds a short coloured message, such as a confirmation or an error. */
export function createNotice(tone: keyof typeof TONE_COLORS, content: string): ContainerBuilder {
	return new ContainerBuilder()
		.setAccentColor(TONE_COLORS[tone])
		.addTextDisplayComponents(createText(content));
}
