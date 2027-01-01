/**
 * Posts activity to Discord and translates failures into queue decisions.
 *
 * @author Braydon (Rainnny)
 */
import { createHash } from "node:crypto";
import { type Client, DiscordAPIError, RESTJSONErrorCodes } from "discord.js";
import type { BoardLink } from "../../storage/types.js";
import type { DeliveryResult, EventPublisher } from "../../sync/types.js";
import type { BoardEvent } from "../../trello/types.js";
import { toMessage } from "../shared/messages.js";
import { renderActivity } from "./activityRenderer.js";

/** The queue decision for a delivery, and why it failed if it did. */
export interface DeliveryOutcome {
	result: DeliveryResult;
	failure: string | null;
}

/** Posts groups of events to linked channels. */
export class ActivityPublisher {
	readonly #client: Client;
	/** Last failure logged per channel, so a broken channel is not logged again on every retry. */
	readonly #loggedFailures = new Map<string, string>();

	constructor(client: Client) {
		this.#client = client;
	}

	/** Posts a group, logs any failure and reports what the queue should do. Never throws. */
	publish: EventPublisher = async (link, events) => {
		const { result, failure } = await this.deliver(link, events);
		if (failure === null) {
			this.#loggedFailures.delete(link.channelId);
			return result;
		}
		if (result === "sent") {
			console.error(`[discord] Dropped an event for channel ${link.channelId}: ${failure}`);
			return result;
		}
		if (result === "gone") {
			this.#loggedFailures.delete(link.channelId);
			console.warn(`[discord] Channel ${link.channelId} is gone: ${failure}`);
			return result;
		}
		if (this.#loggedFailures.get(link.channelId) !== failure) {
			this.#loggedFailures.set(link.channelId, failure);
			console.warn(`[discord] Could not post to channel ${link.channelId}, will retry: ${failure}`);
		}
		return result;
	};

	/** Posts a group and returns the outcome with its reason, for callers that show it to someone. */
	async deliver(link: BoardLink, events: BoardEvent[]): Promise<DeliveryOutcome> {
		// The guild cache is only complete once ready, so an earlier check would wrongly report "gone".
		if (!this.#client.isReady()) {
			return { result: "retry", failure: "Discord is not connected" };
		}
		const guild = this.#client.guilds.cache.get(link.guildId);
		if (!guild) {
			return { result: "gone", failure: "The bot is no longer in the server" };
		}
		if (!guild.available) {
			return { result: "retry", failure: "The server is unavailable due to a Discord outage" };
		}
		try {
			return await this.#send(link, events);
		} catch (error) {
			return { result: classifyFailure(error), failure: describeError(error) };
		}
	}

	async #send(link: BoardLink, events: BoardEvent[]): Promise<DeliveryOutcome> {
		const channel = await this.#client.channels.fetch(link.channelId);
		if (!channel?.isSendable()) {
			return { result: "gone", failure: "The channel cannot receive messages" };
		}

		let message: ReturnType<typeof toMessage>;
		let plainMessage: ReturnType<typeof toMessage>;
		try {
			message = toMessage(renderActivity(events, true));
			plainMessage = toMessage(renderActivity(events, false));
		} catch (error) {
			// Rendering the same events again would fail the same way, so retrying is pointless.
			return { result: "sent", failure: `Rendering failed: ${describeError(error)}` };
		}

		// If a response is lost after Discord posted the message, the nonce stops the retry from posting it twice.
		const nonce = createHash("sha256")
			.update(`${link.id}:${events.map((event) => event.id).join()}`)
			.digest("hex")
			.slice(0, 25);
		try {
			await channel.send({ ...message, nonce, enforceNonce: true });
		} catch (error) {
			if (!isRejectedPayload(error)) {
				throw error;
			}
			// The avatar is the only external media, so it is the likeliest reason for a rejection.
			await channel.send({ ...plainMessage, nonce, enforceNonce: true });
		}
		return { result: "sent", failure: null };
	}
}

/** Decides what the queue should do with a group after a failed Discord request. */
export function classifyFailure(error: unknown): DeliveryResult {
	if (!(error instanceof DiscordAPIError)) {
		return "retry";
	}
	if (error.code === RESTJSONErrorCodes.UnknownChannel || error.code === RESTJSONErrorCodes.UnknownGuild) {
		return "gone";
	}
	return isRejectedPayload(error) ? "sent" : "retry";
}

function isRejectedPayload(error: unknown): boolean {
	return error instanceof DiscordAPIError && error.status === 400;
}

function describeError(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
