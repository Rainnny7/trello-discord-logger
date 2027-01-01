/**
 * Contract between syncing, which decides what to post, and Discord, which posts it.
 *
 * @author Braydon (Rainnny)
 */
import type { BoardLink } from "../storage/types.js";
import type { BoardEvent } from "../trello/types.js";

/**
 * Result of posting one group.
 * - sent: posted, drop it from the queue.
 * - retry: temporary failure, keep it and try again later.
 * - gone: the channel no longer exists, remove the link.
 */
export type DeliveryResult = "sent" | "retry" | "gone";

/** The queue decision for a delivery, and why it failed in words for the server's admins if it did. */
export interface DeliveryOutcome {
	result: DeliveryResult;
	failure: string | null;
}

/** Posts one group of events: same link and card (or none), oldest first, never empty. Must not throw. */
export type EventPublisher = (link: BoardLink, events: BoardEvent[]) => Promise<DeliveryOutcome>;
