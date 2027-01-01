/**
 * Runs polling and delivery on a shared timer.
 *
 * @author Braydon (Rainnny)
 */
import type { DatabaseSync } from "node:sqlite";
import { HealthRepository } from "../storage/healthRepository.js";
import type { LinkRepository } from "../storage/linkRepository.js";
import { QueueRepository } from "../storage/queueRepository.js";
import { SnapshotRepository } from "../storage/snapshotRepository.js";
import type { TrelloClient } from "../trello/trelloClient.js";
import { BoardPoller } from "./boardPoller.js";
import { Deliverer } from "./deliverer.js";
import type { EventPublisher } from "./types.js";

const TICK_MS = 1000;

/** Keeps linked Discord channels up to date with their Trello boards. */
export class SyncService {
	readonly #poller: BoardPoller;
	readonly #deliverer: Deliverer;
	readonly #inFlight = new Set<Promise<void>>();
	#timer: NodeJS.Timeout | null = null;

	constructor(options: {
		database: DatabaseSync;
		links: LinkRepository;
		trello: TrelloClient;
		publish: EventPublisher;
		pollIntervalSeconds: number;
		groupWindowSeconds: number;
	}) {
		const queue = new QueueRepository(options.database);
		const health = new HealthRepository(options.database);
		this.#poller = new BoardPoller({
			...options,
			queue,
			health,
			snapshots: new SnapshotRepository(options.database),
			pollIntervalMs: options.pollIntervalSeconds * 1000,
		});
		this.#deliverer = new Deliverer({
			...options,
			queue,
			health,
			groupWindowMs: options.groupWindowSeconds * 1000,
		});
	}

	/** Begins polling and delivering, starting with anything left queued from before. */
	start(): void {
		if (this.#timer) {
			return;
		}
		this.#poller.start();
		this.#deliverer.start();
		this.#timer = setInterval(() => this.#tick(), TICK_MS);
		this.#tick();
	}

	/** Stops scheduling new work and resolves once what is already running has finished. */
	async stop(): Promise<void> {
		if (this.#timer) {
			clearInterval(this.#timer);
			this.#timer = null;
		}
		this.#poller.stop();
		this.#deliverer.stop();
		await Promise.all(this.#inFlight);
	}

	#tick(): void {
		try {
			for (const work of [...this.#poller.startDuePolls(), ...this.#deliverer.startDueDeliveries()]) {
				this.#inFlight.add(work);
				void work.finally(() => this.#inFlight.delete(work));
			}
		} catch (error) {
			// A passing database problem must not crash the bot; the next tick tries again.
			console.error("[sync] Scheduling failed:", error);
		}
	}
}
