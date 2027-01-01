/**
 * Decides which events a link wants.
 *
 * @author Braydon (Rainnny)
 */
import type { LinkFilters } from "../storage/types.js";
import type { BoardEvent } from "../trello/types.js";

/** Whether the event passes the link's category, list and label filters. */
export function matchesFilters(filters: LinkFilters, event: BoardEvent): boolean {
	if (!filters.categories.includes(event.category)) {
		return false;
	}
	// Changes to the board as a whole have no list that a filter could be about.
	const isAboutList = event.card !== null || event.listIds.length > 0;
	if (
		isAboutList &&
		filters.listIds.length > 0 &&
		!event.listIds.some((id) => filters.listIds.includes(id))
	) {
		return false;
	}
	if (filters.labelIds.length === 0) {
		return true;
	}
	// Of the board-wide changes, only those about a label itself carry one.
	return event.labelIds.some((id) => filters.labelIds.includes(id));
}
