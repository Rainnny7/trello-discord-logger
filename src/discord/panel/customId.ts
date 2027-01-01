/**
 * Encodes panel state in component custom ids, so panels keep working after a restart.
 *
 * @author Braydon (Rainnny)
 */

const PANEL_ACTIONS = [
	"show",
	"categories",
	"lists",
	"labels",
	"clear-missing",
	"pause",
	"resume",
	"test",
	"move",
	"move-to",
	"disconnect",
	"disconnect-confirm",
] as const;

/** Something a person can do in a link's settings panel. */
export type PanelAction = (typeof PANEL_ACTIONS)[number];

/** Zero-based pages of the list and label selects. */
export interface PanelPages {
	lists: number;
	labels: number;
}

/** A decoded settings panel custom id. */
export interface PanelRequest {
	action: PanelAction;
	linkId: number;
	pages: PanelPages;
}

/** Custom id of the select used to pick a link. */
export const LINK_PICKER_ID = "trello:pick";

/** Builds the custom id for a settings panel component. */
export function buildPanelId(action: PanelAction, linkId: number, pages: PanelPages): string {
	return `trello:${action}:${linkId}:${pages.lists}:${pages.labels}`;
}

/** Decodes a settings panel custom id, or returns null if it is something else. */
export function parsePanelId(customId: string): PanelRequest | null {
	const match = /^trello:([a-z-]+):(\d+):(-?\d+):(-?\d+)$/.exec(customId);
	const action = PANEL_ACTIONS.find((candidate) => candidate === match?.[1]);
	if (!match || !action) {
		return null;
	}
	return {
		action,
		linkId: Number(match[2]),
		pages: { lists: Number(match[3]), labels: Number(match[4]) },
	};
}

/** Builds the custom id for a button that turns the link picker to a page. */
export function buildPickerPageId(page: number): string {
	return `trello:pick-page:${page}`;
}

/** Decodes a link picker page button, or returns null if it is something else. */
export function parsePickerPageId(customId: string): number | null {
	const match = /^trello:pick-page:(-?\d+)$/.exec(customId);
	return match ? Number(match[1]) : null;
}
