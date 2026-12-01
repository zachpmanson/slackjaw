# slackjaw

Relays one Slack channel to one XMPP multi-user chat (MUC) room, both ways.

- Slack to XMPP: each message from a person in the channel goes to the room as `<Display Name> text`.
- XMPP to Slack: each live message in the room goes to the channel, posted under the sender's nick.
- The bridge skips its own messages on both sides, Slack edits and deletes, bot posts, and the room history that XMPP replays on join.

Built on the [Bolt for JavaScript (TypeScript) template](https://github.com/slack-samples/bolt-ts-starter-template), Socket Mode, and [`@xmpp/client`](https://github.com/xmppjs/xmpp.js).

## Setup

1. Create the Slack app from [manifest.json](./manifest.json), or let `slack run` create it.
2. Invite the bot to the channel: `/invite @slack-bridge`.
3. Create an XMPP account for the bridge, for example with `msg register slack-bridge`.
4. Put the variables below in `.env`. `slack run` supplies the two Slack tokens itself.

| Variable               | Example                                                           |
| ---------------------- | ----------------------------------------------------------------- |
| `SLACK_BOT_TOKEN`      | `xoxb-…` (only for `npm start`)                                   |
| `SLACK_APP_TOKEN`      | `xapp-…`, scope `connections:write` (only for `npm start`)        |
| `SLACK_BRIDGE_CHANNEL` | `C0123456789`                                                     |
| `XMPP_SERVICE`         | `xmpps://chat.example.org:5223` or `wss://chat.example.org/ws`    |
| `XMPP_DOMAIN`          | `chat.example.org`                                                |
| `XMPP_USERNAME`        | `slack-bridge`                                                    |
| `XMPP_PASSWORD_FILE`   | `/run/agenix/slack-bridge-xmpp-password` (or set `XMPP_PASSWORD`) |
| `XMPP_ROOM`            | `bridge@conference.chat.example.org`                              |
| `XMPP_NICK`            | `slack` (default)                                                 |

## Run

```sh
slack run      # development, with the Slack CLI
npm run build && npm start
npm test       # build, lint, tests
```

## Layout

- `app.ts`: connects to the XMPP room, then starts the Bolt app.
- `bridge/relay.ts`: which messages to relay, and the text conversion. Covered by `tests/bridge/relay.test.ts`.
- `bridge/xmpp-room.ts`: the XMPP connection and the room join.
- `listeners/messages/relay-to-xmpp.ts`: the Slack message listener.

## Not done yet

- Slack mentions (`<@U123>`), channel links and files go to XMPP as raw text.
- Threads: thread replies stay in Slack unless they are also sent to the channel.
- Edits, deletes and reactions are not relayed.
- One channel and one room only.
