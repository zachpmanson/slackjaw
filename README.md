# slackjaw

Bridges every Slack channel the bot can see to its own XMPP multi-user chat (MUC) room, both ways.

- Slack to XMPP: each message from a person in a bridged channel goes to its room as `<Display Name> text`.
- XMPP to Slack: each live message in a bridged room goes to its channel, posted under the sender's nick.
- The bridge skips its own messages on both sides, Slack edits and deletes, bot posts, and the room history that XMPP replays on join.

Built on the [Bolt for JavaScript (TypeScript) template](https://github.com/slack-samples/bolt-ts-starter-template), Socket Mode, and [`@xmpp/client`](https://github.com/xmppjs/xmpp.js).

## Which channels are bridged

- Every public channel. The bot joins each one at startup and each new one when it is created.
- Every private channel a person invites the bot to.
- When the bot is added to a channel that has no bridge yet, it creates one.

Each bridge is one room, named after the channel when the bridge was made: `#general` becomes `general@<XMPP_MUC_SERVICE>`.

- If that room already exists and the bridge did not create it, the bridge uses `general-<channel id>` instead. It never takes over a room it did not create.
- A channel name that is not a valid room address (non-Latin, for example) uses the channel ID.
- New rooms are persistent, archived (MAM), hidden from the room list, and members-only. Each `XMPP_ROOM_OWNERS` JID becomes an owner and gets an invite.
- A rename changes only the room title. A room address never changes.
- Archiving, deleting or removing the bot from a channel stops its bridge. The room and its history stay. Unarchiving or inviting the bot again resumes it in the same room.
- The bot does not rejoin a public channel someone removed it from. Invite it again to resume.

The bridges are saved in a JSON state file, keyed by Slack channel ID. If the file can't be read, the bridge stops instead of starting over, because starting over would create a second room for every channel.

## Setup

1. Create the Slack app from [manifest.json](./manifest.json), or let `slack run` create it. After a scope change, reinstall the app.
2. Create an XMPP account for the bridge, for example with `msg register slack-bridge`. It must be allowed to create rooms on the MUC service.
3. Put the variables below in `.env`. `slack run` supplies the two Slack tokens itself.

| Variable               | Example                                                                          |
| ---------------------- | -------------------------------------------------------------------------------- |
| `SLACK_BOT_TOKEN`      | `xoxb-…` (only for `pnpm start`)                                                 |
| `SLACK_APP_TOKEN`      | `xapp-…`, scope `connections:write` (only for `pnpm start`)                      |
| `XMPP_SERVICE`         | `xmpps://chat.example.org:5223` or `wss://chat.example.org/ws`                   |
| `XMPP_DOMAIN`          | `chat.example.org`                                                               |
| `XMPP_USERNAME`        | `slack-bridge`                                                                   |
| `XMPP_PASSWORD_FILE`   | `/run/agenix/slack-bridge-xmpp-password` (or set `XMPP_PASSWORD`)                |
| `XMPP_NICK`            | `slack` (default)                                                                |
| `XMPP_MUC_SERVICE`     | `muc.chat.example.org` (default: `muc.` + `XMPP_DOMAIN`)                         |
| `XMPP_ROOM_OWNERS`     | `you@chat.example.org,other@chat.example.org`                                    |
| `SLACKJAW_STATE_FILE`  | default: `$STATE_DIRECTORY/bridges.json`, or `./bridges.json`                    |
| `SLACK_BRIDGE_CHANNEL` | Optional. With `XMPP_ROOM`, bridges this channel to an existing room             |
| `XMPP_ROOM`            | Optional. `bridge@conference.chat.example.org`; the bridge never reconfigures it |

## Run

```sh
slack run      # development, with the Slack CLI
pnpm build && pnpm start
pnpm test      # build, lint, tests
nix build      # the package, as naboo runs it
```

## Layout

- `app.ts`: loads the saved bridges, joins their rooms, starts the Bolt app, then catches up with Slack.
- `bridge/bridges.ts`: which channel goes to which room, and creating, renaming and stopping bridges.
- `bridge/reconcile.ts`: the startup catch-up: join public channels, bridge every channel the bot is in, stop bridges for channels it left.
- `bridge/xmpp-rooms.ts` and `bridge/muc-stanzas.ts`: the XMPP connection, room joins and room setup.
- `bridge/state-store.ts`: the state file.
- `bridge/relay.ts`: which messages to relay, and the text conversion.
- `listeners/messages/relay-to-xmpp.ts`: the Slack message listener.
- `listeners/channels/index.ts`: Slack channel events.

## Not done yet

- Slack mentions (`<@U123>`), channel links and files go to XMPP as raw text.
- Threads: thread replies stay in Slack unless they are also sent to the channel.
- Edits, deletes and reactions are not relayed.
- Messages sent while the bridge is disconnected are not relayed later.
