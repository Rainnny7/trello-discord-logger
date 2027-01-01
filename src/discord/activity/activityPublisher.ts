/**
 * Posts activity to Discord, keeps recent card messages up to date and translates failures into queue
 * decisions.
 *
 * @author Braydon (Rainnny)
 */
import { createHash } from "node:crypto";
import { type Client, DiscordAPIError, RESTJSONErrorCodes, type SendableChannels } from "discord.js";
import type { CardMessage, CardMessageRepository } from "../../storage/cardMessageRepository.js";
import type { BoardLink } from "../../storage/types.js";
import type { DeliveryOutcome, DeliveryResult, EventPublisher } from "../../sync/types.js";
import type { BoardEvent } from "../../trello/types.js";
import { toMessage } from "../shared/messages.js";
import type { ServerAllowlist } from "../shared/serverAllowlist.js";
import { type RenderedActivity, renderActivity } from "./activityRenderer.js";

/** How long after posting a card's message further changes are added to it. */
const EDIT_WINDOW_MS = 10 * 60_000;

/** Rendering the same events again would fail the same way, so this is never worth retrying. */
class RenderingError extends Error {}

/** Posts groups of events to linked channels. */
export class ActivityPublisher {
	readonly #client: Client;
	readonly #cardMessages: CardMessageRepository;
	readonly #allowlist: ServerAllowlist;
	/** Last failure logged per channel, so a broken channel is not logged again on every retry. */
	readonly #loggedFailures = new Map<string, string>();

	constructor(client: Client, cardMessages: CardMessageRepository, allowlist: ServerAllowlist) {
		this.#client = client;
		this.#cardMessages = cardMessages;
		this.#allowlist = allowlist;
	}

	/** Posts a group, logs any failure and reports the outcome. Never throws. */
	publish: EventPublisher = async (link, events) => {
		const outcome = await this.deliver(link, events);
		const { result, failure } = outcome;
		if (failure === null) {
			this.#loggedFailures.delete(link.channelId);
			return outcome;
		}
		if (result === "sent") {
			console.error(`[discord] Dropped an event for channel ${link.channelId}: ${failure}`);
			return outcome;
		}
		if (result === "gone") {
			this.#loggedFailures.delete(link.channelId);
			console.warn(`[discord] Channel ${link.channelId} is gone: ${failure}`);
			return outcome;
		}
		if (this.#loggedFailures.get(link.channelId) !== failure) {
			this.#loggedFailures.set(link.channelId, failure);
			console.warn(`[discord] Could not post to channel ${link.channelId}, will retry: ${failure}`);
		}
		return outcome;
	};

	/** Posts a group and returns the outcome with its reason, for callers that show it to someone. */
	async deliver(link: BoardLink, events: BoardEvent[]): Promise<DeliveryOutcome> {
		// Kept for later rather than "gone", so a mistake in the setting never deletes a server's links.
		if (!this.#allowlist.allows(link.guildId)) {
			return { result: "retry", failure: "The server is not in ALLOWED_GUILD_IDS" };
		}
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
		// Only card messages are remembered, so board changes and test messages are always posted on their own.
		const cardId = events[0]?.card?.id;
		const recentMessage =
			cardId === undefined
				? null
				: this.#cardMessages.find(link.id, cardId, Date.now() - EDIT_WINDOW_MS);
		// The bot does not receive message events, so the channel's newest message has to be asked for.
		const channel = await this.#client.channels.fetch(link.channelId, { force: recentMessage !== null });
		if (!channel?.isSendable()) {
			return { result: "gone", failure: "The channel cannot receive messages" };
		}
		const unsentEvents = recentMessage
			? await this.#addToRecentMessage(channel, recentMessage, events)
			: events;
		if (unsentEvents.length > 0) {
			await this.#post(channel, link, unsentEvents);
		}
		return { result: "sent", failure: null };
	}

	/** Edits new events into the card's message where possible and returns those that still need a post. */
	async #addToRecentMessage(
		channel: SendableChannels,
		recentMessage: CardMessage,
		events: BoardEvent[],
	): Promise<BoardEvent[]> {
		let message = recentMessage;
		if (message.pendingEvents.length > 0) {
			// Discord may have applied the unconfirmed edit. Repeating it is harmless, but posting its events
			// could show them twice, so it is settled first even if the message is no longer recent.
			const settledMessage = await this.#edit(channel, message, message.pendingEvents);
			if (!settledMessage) {
				return withoutEvents(events, message.events);
			}
			message = settledMessage;
		}
		const newEvents = withoutEvents(events, message.events);
		const isEditable =
			channel.lastMessageId === message.messageId && Date.now() - message.postedAt <= EDIT_WINDOW_MS;
		if (newEvents.length === 0 || !isEditable) {
			return newEvents;
		}
		return (await this.#edit(channel, message, newEvents)) ? [] : newEvents;
	}

	/** Adds events to a message. Returns null if they do not fit or Discord refused, so nothing was added. */
	async #edit(
		channel: SendableChannels,
		message: CardMessage,
		addedEvents: BoardEvent[],
	): Promise<CardMessage | null> {
		const events = [...message.events, ...addedEvents];
		const { container, isComplete } = render(events);
		if (!isComplete) {
			return null;
		}
		// Written first, so that a lost response or a crash is known to have left the edit unconfirmed.
		this.#cardMessages.save({ ...message, pendingEvents: addedEvents });
		try {
			await channel.messages.edit(message.messageId, toMessage(container));
		} catch (error) {
			if (!isRefused(error)) {
				throw error;
			}
			this.#cardMessages.delete(message.linkId, message.cardId);
			return null;
		}
		const editedMessage = { ...message, events, pendingEvents: [] };
		this.#cardMessages.save(editedMessage);
		return editedMessage;
	}

	async #post(channel: SendableChannels, link: BoardLink, events: BoardEvent[]): Promise<void> {
		// If a response is lost after Discord posted the message, the nonce stops the retry from posting it twice.
		const nonce = createHash("sha256")
			.update(`${link.id}:${events.map((event) => event.id).join()}`)
			.digest("hex")
			.slice(0, 25);
		const { id } = await channel.send({
			...toMessage(render(events).container),
			nonce,
			enforceNonce: true,
		});
		const postedAt = Date.now();
		this.#cardMessages.deleteStale(postedAt - EDIT_WINDOW_MS);
		const cardId = events[0]?.card?.id;
		if (cardId !== undefined) {
			this.#cardMessages.save({
				linkId: link.id,
				channelId: link.channelId,
				cardId,
				messageId: id,
				events,
				pendingEvents: [],
				postedAt,
			});
		}
	}
}

function render(events: BoardEvent[]): RenderedActivity {
	try {
		return renderActivity(events);
	} catch (error) {
		throw new RenderingError(`Rendering failed: ${error instanceof Error ? error.message : error}`);
	}
}

function withoutEvents(events: BoardEvent[], excludedEvents: BoardEvent[]): BoardEvent[] {
	const excludedIds = new Set(excludedEvents.map((event) => event.id));
	return events.filter((event) => !excludedIds.has(event.id));
}

/** Decides what the queue should do with a group after a failed Discord request. */
export function classifyFailure(error: unknown): DeliveryResult {
	if (error instanceof RenderingError) {
		return "sent";
	}
	if (!(error instanceof DiscordAPIError)) {
		return "retry";
	}
	if (error.code === RESTJSONErrorCodes.UnknownChannel || error.code === RESTJSONErrorCodes.UnknownGuild) {
		return "gone";
	}
	return error.status === 400 ? "sent" : "retry";
}

/** Whether Discord answered that it did not apply a request, as opposed to an outage or a lost response. */
function isRefused(error: unknown): boolean {
	return error instanceof DiscordAPIError && error.status >= 400 && error.status < 500;
}

/** Explains a failure in plain words where the cause is known. */
function describeError(error: unknown): string {
	if (error instanceof DiscordAPIError) {
		if (error.code === RESTJSONErrorCodes.MissingAccess) {
			return "The bot cannot see the channel";
		}
		if (error.code === RESTJSONErrorCodes.MissingPermissions) {
			return "The bot is not allowed to post in the channel";
		}
		if (error.status >= 500) {
			return `Discord is having problems (${error.status})`;
		}
	} else if (!(error instanceof RenderingError)) {
		return `Discord could not be reached (${error instanceof Error ? error.message : error})`;
	}
	return error instanceof Error ? error.message : String(error);
}
