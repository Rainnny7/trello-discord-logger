# Trello Discord Logger

A self-hosted Discord bot that logs Trello board activity to your Discord channels. Connect any number of boards to any number of channels, and choose what each one posts.

- No domain, open port or webhook setup: the bot checks Trello every 15 seconds.
- Filter each connection by type of change, list or label.
- A burst of edits to a card becomes one short message. Further changes within 10 minutes are added to it, as long as nothing newer is in the channel.
- Changes made while the bot is offline are posted when it comes back, as far as Trello's history allows.

## Setup

You need [Docker](https://docs.docker.com/get-docker/) with Compose.

### 1. Create the Discord bot

1. Open the [Discord Developer Portal](https://discord.com/developers/applications) and create an application.
2. On the **Bot** page, press **Reset Token** and copy the token.
3. Turn off **Public Bot** if only you should be able to add it. You may need to set the install link to **None** on the **Installation** page first.

### 2. Get your Trello key and token

1. Open the [Trello Power-Up admin page](https://trello.com/power-ups/admin) and create a Power-Up. The iframe URL can stay empty.
2. On its **API key** page, generate a key and copy it.
3. Follow the **Token** link beside the key, approve access and copy the token.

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

All commands need the **Manage Server** permission.

| Command           | What it does                              |
| ----------------- | ----------------------------------------- |
| `/trello connect` | Connect a board to a channel              |
| `/trello manage`  | Change filters, pause, test or disconnect |
| `/trello list`    | Show every connection in this server      |

> [!WARNING]
> Anyone with Manage Server, in any server the bot is in, can connect any board its Trello account can see. Only add the bot to servers you trust, or use a Trello account with access to just the boards you need.

## What gets logged

Cards, moves, comments, checklists, labels, members, dates, attachments, lists and board changes.

Trello leaves some changes out of the history the bot reads:

- **Label changes and checklist items added, renamed or removed** are found by comparing the board with the previous check. These are posted without a name, because Trello doesn't say who made the change. A change undone between two checks is missed.
- **Edited or deleted comments and members removed from a board** aren't logged.

## Settings

Set these in `.env`, then run `docker compose up -d` again.

| Variable                | Default  | Meaning                                        |
| ----------------------- | -------- | ---------------------------------------------- |
| `DISCORD_TOKEN`         | required | Discord bot token                              |
| `TRELLO_API_KEY`        | required | Trello API key                                 |
| `TRELLO_TOKEN`          | required | Trello token                                   |
| `POLL_INTERVAL_SECONDS` | `15`     | How often to check Trello                      |
| `GROUP_WINDOW_SECONDS`  | `10`     | Quiet time before a group of changes is posted |

## Updating

```sh
git pull
docker compose pull
docker compose up -d
```

Connections are kept in the `data` folder next to `docker-compose.yml`. Back up that folder to keep them safe.

## Development

Needs Node.js 24 or newer.

```sh
npm install
npm run dev
```

Check changes with `npm test`, `npm run typecheck` and `npm run lint`.

## Licence

[MIT](LICENSE)
