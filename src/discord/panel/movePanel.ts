/**
 * Renders the step for moving a link to another channel.
 *
 * @author Braydon (Rainnny)
 */
import {
	ActionRowBuilder,
	ButtonBuilder,
	ButtonStyle,
	ChannelSelectMenuBuilder,
	type ContainerBuilder,
} from "discord.js";
import type { BoardLink } from "../../storage/types.js";
import { LOG_CHANNEL_TYPES } from "../shared/channelAccess.js";
import { formatName } from "../shared/markdown.js";
import { createNotice } from "../shared/messages.js";
import { buildPanelId, type PanelPages } from "./customId.js";

/** Asks which channel a link should post to instead. */
export function renderMovePanel(link: BoardLink, pages: PanelPages): ContainerBuilder {
	return createNotice(
		"info",
		`### Move ${formatName(link.boardName, 100)}\nCurrently posting to <#${link.channelId}>. Its settings and any changes waiting to post move too. Messages already posted stay.`,
	)
		.addActionRowComponents(
			new ActionRowBuilder<ChannelSelectMenuBuilder>().addComponents(
				new ChannelSelectMenuBuilder()
					.setCustomId(buildPanelId("move-to", link.id, pages))
					.setPlaceholder("Choose the new channel")
					.setChannelTypes(...LOG_CHANNEL_TYPES),
			),
		)
		.addActionRowComponents(
			new ActionRowBuilder<ButtonBuilder>().addComponents(
				new ButtonBuilder()
					.setCustomId(buildPanelId("show", link.id, pages))
					.setLabel("Cancel")
					.setStyle(ButtonStyle.Secondary),
			),
		);
}
