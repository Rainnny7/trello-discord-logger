# Trello Discord Logger

A self-hosted Discord bot that logs Trello board activity to your Discord channels. Connect any number of boards to any number of channels, and choose what each one posts.

- No domain, open port or webhook setup: the bot checks Trello every 15 seconds.
- Filter each connection by type of change, list or label.
- A burst of edits to a card becomes one short message. Further changes within 10 minutes are added to it, as long as nothing newer is in the channel.
- Changes made while the bot is offline are posted when it comes back, [within limits](#backlog-limits).

## Setup

You need [Docker](https://docs.docker.com/get-docker/) with Compose.

### 1. Create the Discord bot

1. Open the [Discord Developer Portal](https://discord.com/developers/applications) and create an application.
2. On the **Bot** page, press **Reset Token** and copy the token.
3. **Required:** set the install link to **None** on the **Installation** page, then turn off **Public Bot** on the **Bot** page. Otherwise anyone can add the bot to their own server and connect your boards.

### 2. Get your Trello key and token

1. Open the [Trello Power-Up admin page](https://trello.com/power-ups/admin) and create a Power-Up. The iframe URL can stay empty.
2. On its **API key** page, generate a key and copy it.
3. Open this link with your key in place of `YOUR_KEY`, approve access and copy the token. It is read-only and never expires:

    ```
    https://trello.com/1/authorize?expiration=never&scope=read&response_type=token&name=DiscordLogger&key=YOUR_KEY
    ```

The bot sees every board that this Trello account can see, and only reads from Trello.

### 3. Start it

```sh
git clone https://github.com/Rainnny7/trello-discord-logger.git
cd trello-discord-logger
cp .env.example .env
# Fill in DISCORD_TOKEN, TRELLO_API_KEY and TRELLO_TOKEN in .env
docker compose up -d
docker compose logs bot
```

Open the invite link printed in the logs to add the bot to your server.

### 4. Connect a board

Run `/trello connect` in Discord and pick a board and a channel. A settings panel opens where you can choose what gets posted.

## Commands

All commands need the **Manage Server** permission. Granting `/trello` to another role in Discord's Integrations settings doesn't bypass this.

| Command           | What it does                                                       |
| ----------------- | ------------------------------------------------------------------ |
| `/trello connect` | Connect a board to a channel                                       |
| `/trello manage`  | Change filters, move to another channel, pause, test or disconnect |
| `/trello list`    | Show every connection in this server and whether it works          |

The list and the settings panel show any problem and when it began, such as a missing channel permission or a board the bot can no longer read. They also show the last successful check and how many changes are waiting to be posted.

To move a connection, press **Move** in its settings panel. It keeps its filters and waiting changes.

> [!WARNING]
> Anyone with Manage Server, in any server the bot is in, can connect any board its Trello account can see. Only add the bot to servers you trust, limit it with `ALLOWED_GUILD_IDS`, or use a Trello account with access to just the boards you need.

## What gets logged

Cards, moves, comments, checklists, labels, members, dates, attachments, lists and board changes. This includes boards being closed or reopened, labels being created or deleted, and due dates and assignees on checklist items.

Trello leaves some changes out of the history the bot reads:

- **Label changes, and checklist item changes other than ticking one,** are found by comparing the board with the previous check. These are posted without a name, because Trello doesn't say who made the change. A change undone between two checks is missed.
- **Edited or deleted comments and members removed from a board** aren't logged.

### Backlog limits

If changes can't be posted, or the bot was offline, up to 100 changes per connection are kept for 24 hours. Anything beyond that is replaced by a single "N older changes skipped" line.

## Settings

Set these in `.env`, then run `docker compose up -d` again.

| Variable                | Default  | Meaning                                        |
| ----------------------- | -------- | ---------------------------------------------- |
| `DISCORD_TOKEN`         | required | Discord bot token                              |
| `TRELLO_API_KEY`        | required | Trello API key                                 |
| `TRELLO_TOKEN`          | required | Trello token                                   |
| `POLL_INTERVAL_SECONDS` | `15`     | How often to check Trello                      |
| `GROUP_WINDOW_SECONDS`  | `10`     | Quiet time before a group of changes is posted |
| `ALLOWED_GUILD_IDS`     | all      | Server IDs to work in, separated by commas     |

In servers missing from `ALLOWED_GUILD_IDS`, the bot refuses commands and posts nothing. It doesn't leave them or delete their connections, which carry on if you allow the server again. To copy a server's ID, turn on Developer Mode in Discord's settings and right-click the server.

## Updating

```sh
git pull
docker compose pull
docker compose up -d
```

## Backups

Connections are kept in the `data` folder next to `docker-compose.yml`. Stop the bot before copying it, as a copy of a running database can be incomplete or broken:

```sh
docker compose stop bot
cp -r data ../trello-discord-logger-backup
docker compose start bot
```

On Linux the container takes ownership of `data` for its own user (UID 1000), so you may need `sudo` to change or restore it.

## Rolling back

Each published image is also tagged with its full commit SHA. To run an earlier one, add this to `.env` and run `docker compose up -d`:

```sh
IMAGE_TAG=<commit SHA>
```

If the newer release changed how data is stored, restore a backup taken before updating. Remove the line and [update](#updating) to return to the latest release.

## Development

Needs Node.js 24 or newer.

```sh
npm install
npm run dev
```

Check changes with `npm test`, `npm run typecheck` and `npm run lint`.

## Licence

[MIT](LICENSE)
