/**
 * Decides which Discord servers the bot works in.
 *
 * @author Braydon (Rainnny)
 */

/** The servers allowed by the ALLOWED_GUILD_IDS setting. An empty list allows every server. */
export class ServerAllowlist {
	readonly #guildIds: ReadonlySet<string>;

	constructor(guildIds: string[]) {
		this.#guildIds = new Set(guildIds);
	}

	/** Whether only some servers are allowed. */
	get isRestricted(): boolean {
		return this.#guildIds.size > 0;
	}

	allows(guildId: string): boolean {
		return !this.isRestricted || this.#guildIds.has(guildId);
	}
}
