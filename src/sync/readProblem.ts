/**
 * Explains failed Trello reads in plain words.
 *
 * @author Braydon (Rainnny)
 */
import { TrelloError } from "../trello/trelloClient.js";

/** Describes why a board could not be read. Never contains secrets. */
export function describeReadProblem(error: unknown): string {
	if (!(error instanceof TrelloError)) {
		return "Something went wrong in the bot while checking the board";
	}
	switch (error.status) {
		case 0:
			return "Trello could not be reached";
		case 401:
			return "Trello rejected the bot's token. It may be revoked, or lack access to this board";
		case 404:
			return "The board was not found. It may be deleted, or no longer shared with the bot's Trello account";
		case 429:
			return "Trello is limiting how often the bot may check";
		default:
			return error.status >= 500
				? `Trello is having problems (${error.status})`
				: `Trello answered with an error (${error.status})`;
	}
}
