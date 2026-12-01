# slackjaw

Bridges every Slack channel the bot can see to its own XMPP multi-user chat (MUC) room, both ways. Each Slack person and each other Slack bot speaks in XMPP from their own address.

- Slack to XMPP: each message from a person in a bridged channel goes to its room from `<slack username>@<XMPP_COMPONENT_DOMAIN>`, with their Slack display name as nick.
- Slack to XMPP: each message from another app or incoming webhook goes to its room from `bot-<bot id>@<XMPP_COMPONENT_DOMAIN>`, with the bot's name as nick. See [Other bots](#other-bots).
- XMPP to Slack: each live message in a bridged room goes to its channel, posted under the sender's nick.
- Direct messages: an XMPP chat message to a Slack person's address reaches them as a Slack DM from slackjaw, and their reply goes back from their address. See [Direct messages](#direct-messages).
- Slack thread replies stay in their thread on both sides. See [Threads](#threads).
- Reactions: each side's emoji reactions show on the other, on messages the bridge relayed. See [Reactions](#reactions).
- The bridge skips its own messages on both sides, Slack edits and deletes, and the room history that XMPP replays on join.

Built on the [Bolt for JavaScript (TypeScript) template](https://github.com/slack-samples/bolt-ts-starter-template), Socket Mode, and [`@xmpp/component`](https://github.com/xmppjs/xmpp.js).

## How it connects to XMPP

slackjaw is an XMPP component ([XEP-0114](https://xmpp.org/extensions/xep-0114.html)), not a client. The XMPP server gives it a domain of its own, `XMPP_COMPONENT_DOMAIN`, and it can send as any address on that domain without accounts.

- The bridge itself is the bare domain. It creates, configures and owns the rooms.
- Each Slack person is `<slack username>@<domain>`. A username that is not a valid address uses the Slack user ID.
- A person joins a room the first time they speak in its channel. In rooms the bridge owns, the bridge makes them a member first.
- When a person's Slack display name changes, their nick changes with their next message. If the nick is taken, they join as `Name_`.

The domain needs no DNS record or certificate: only the XMPP server it connects to routes it.

## Mentions, channels, links and dates

Slack to XMPP:

| Slack                            | XMPP                                                                                                                            |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `@Zach`                          | `@Zach`, using their nick in that room, with a [XEP-0372](https://xmpp.org/extensions/xep-0372.html) reference to their address |
| `#general`                       | `#general`                                                                                                                      |
| `@here`, `@channel`, `@everyone` | `@here`, `@channel`, `@everyone`, with a reference to each person in the room who is not a Slack person                         |
| `@eng` (user group)              | `@eng`, with a reference to each member of the group whose Slack person is in the room                                          |
| a link with a label              | `label (https://…)`                                                                                                             |
| a date (`<!date^…>`)             | the date in `SLACKJAW_TIME_ZONE`, such as `Tuesday, February 18th, 2014 6:39 AM`                                                |

- A reference points at the person's real address where the bridge can see it, and at their room address (`room@muc/nick`) where it can't. Clients that read references highlight the message for them.
- Dates support all of Slack's tokens: `{date_num}`, `{date}`, `{date_short}`, `{date_long}`, their `_pretty` forms (`today`, `yesterday`, `tomorrow`), `{time}`, `{time_secs}` and `{ago}`. A date with any other token shows Slack's fallback text. A date with a link is followed by the link, like a labelled link.

XMPP to Slack, a Slack person becomes a real Slack mention when the message:

- starts with their nick and `:` or `,` (`Zach: lunch?`),
- has `@` and their nick (`ask @Zach`), or
- has a XEP-0372 mention reference to their address.

The bridge knows a Slack person's nick in a room once they have spoken there since it started.

- `@here`, `@channel` and `@everyone` become real Slack broadcasts and notify the channel. In the channels listed in `SLACK_NO_BROADCAST_CHANNELS`, they stay plain text.
- `@` and a user group's handle (`@eng`) becomes a mention of that group, which notifies its members. The bridge reads the user groups from Slack at most every ten minutes.
- Everything else stays plain text.

Nothing inside code becomes a mention, broadcast, channel or link, in either direction.

## Formatting

Slack mrkdwn and XMPP [Message Styling (XEP-0393)](https://xmpp.org/extensions/xep-0393.html) use the same markers, so most formatting passes through unchanged:

| Slack                            | XMPP                                                       |
| -------------------------------- | ---------------------------------------------------------- |
| `*bold*`                         | `*bold*`                                                   |
| `_italic_`                       | `_italic_`                                                 |
| `~strike~`                       | `~strike~`                                                 |
| `` `code` ``                     | `` `code` ``                                               |
| ` ```code``` `, fences anywhere  | ` ``` ` on its own line, the code, then ` ``` ` on its own |
| `> quote`, `>>> rest of message` | `> quote` on each line                                     |
| `:tada:`                         | 🎉. Custom and unknown emoji stay `:name:`                 |

The bridge never changes the characters of a message: mostly bots read these rooms, and a command, glob or ID must arrive exactly as sent. Where the two sides disagree about styling, it can only choose where markers go:

- Slack styles a span after punctuation, as in `(*bold*)`. XMPP only starts a span at the start of a line, after a space, or right after another opening marker. Such a span reaches XMPP with its markers as plain text.
- XMPP lets a word continue right after a closing marker (`*bold*er`). Slack does not. Such a span reaches Slack with its markers as plain text.
- Text one side shows plainly can show styled on the other. `use *args and **kwargs` is plain in Slack but partly bold in XMPP, and a literal `> ` at the start of a Slack quote line shows as a nested XMPP quote. Neither side has an escape character, so the text goes through as written.
- Neither side styles across lines or inside code.
- Slack quotes don't nest. Deeper XMPP quote levels show as `>` inside a Slack quote.
- Text after the opening ` ``` ` of an XMPP code block (a language hint) is dropped. A code block without a closing ` ``` ` ends with the message, as in XMPP.

XMPP's XHTML-IM (XEP-0071) is ignored; only the plain body is read and written.

## Other bots

Posts by other Slack apps, incoming webhooks and workflows are relayed like a person's.

- Each bot is `bot-<bot ID, lowercased>@<domain>`, such as `bot-b0123abcd@user.chat.example.org`. The bot ID stays the same when the bot is renamed, so a bot keeps its address, and it can't clash with a Slack username.
- Its nick is the name it posted under (a webhook's `username`), or else the bot's name. Its avatar is the icon it posted with, or else the bot's icon. Its vCard has both, once it has spoken since the bridge started.
- A bot puppet never becomes a Slack mention: `@GitHub` from XMPP stays plain text.
- A Slack app that also has a bot user still speaks from its bot address, not its user's, so a Slack `@mention` of that bot user points to a different address.

At startup the bridge asks Slack (`auth.test`, `bots.info`) for its own user, bot and app IDs. It skips any post from that user, bot or app, so a message it posted from XMPP never comes back.

Many bots post Block Kit `blocks` or legacy `attachments`, with a `text` that is empty or only a notification fallback. The bridge builds the message from them:

| Slack                                                | XMPP                                                                                                                          |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `header`, `section` text and fields, `context` text  | each on its own line                                                                                                          |
| a button with a URL (section accessory or `actions`) | `label (https://…)`. Buttons without a URL are dropped                                                                        |
| `image` block                                        | `title (https://…image)`                                                                                                      |
| `rich_text`                                          | its text, styles, links, mentions, lists, code blocks and quotes                                                              |
| `divider`, inputs and other interactive blocks       | dropped                                                                                                                       |
| attachment                                           | `pretext`, author, `title (title_link)`, `text`, then `title: value` per field; its `fallback` only when it has none of these |

- When the blocks include anything besides `rich_text`, the blocks replace `text`. A person's message keeps its `text`, since its `rich_text` blocks say the same thing.
- A `text` equal to an attachment's `fallback` is dropped. Any other `text` comes first, then each attachment.
- The result goes through the same mention, link and formatting conversion as a person's message.

## Avatars

- In XMPP, each Slack person's avatar is their Slack profile picture. The bridge answers vCard requests ([XEP-0054](https://xmpp.org/extensions/xep-0054.html)) for their address with their display name and picture, and announces the picture's hash in their room presence ([XEP-0153](https://xmpp.org/extensions/xep-0153.html)), so clients know to fetch it.
- The bridge knows a person once they have spoken since it started. Until then, their vCard is empty.
- A vCard request to a person's room nick reaches the bridge too: ejabberd sends it on to their address, whatever the room's "allow queries to users" setting.
- In Slack, a message from XMPP shows the sender's XMPP avatar when `XMPP_AVATAR_URL_BASE` and `XMPP_AVATAR_DOMAINS` are set. The bridge sets the message's `icon_url` to `<XMPP_AVATAR_URL_BASE>/<sender's bare JID>?h=<photo hash>`, so the XMPP server must serve each account's vCard photo at that URL over public HTTPS. Slack fetches it, and the hash makes Slack fetch it again when the avatar changes.
- The bridge learns each sender's real JID from the room's presence, which it only sees where it is a moderator, as in the rooms it created, or where the room shows real JIDs to everyone. In a room it only joined, such as `XMPP_ROOM`, senders usually keep the app icon. It learns the photo hash from the same presence ([XEP-0153](https://xmpp.org/extensions/xep-0153.html)).
- Otherwise, and for senders whose domain is not in `XMPP_AVATAR_DOMAINS` or who have no avatar, messages from XMPP show the app icon.

## Files

Slack to XMPP:

- Each file shared in a bridged channel is downloaded with the bot token and uploaded to the XMPP server's HTTP File Upload service ([XEP-0363](https://xmpp.org/extensions/xep-0363.html)), asking for the upload slot as the sender's address.
- The message text goes first, then one message per file whose body is the file's link, with an out-of-band link ([XEP-0066](https://xmpp.org/extensions/xep-0066.html)) so clients show it inline.
- A file over `SLACKJAW_MAX_FILE_MB` (default 25) is not downloaded. Its name and size go instead, as in `film.mov (40 MB, too large to bridge)`. A file that fails to download or upload goes as `report.pdf (3.1 MB, could not be bridged)`.
- The upload service is `XMPP_UPLOAD_SERVICE`, or the one found by service discovery on the server above the component domain (`chat.example.org` for `user.chat.example.org`).
- The XMPP server decides how long files live. Once it deletes one, the message still has its name in the link.

XMPP to Slack:

- A message with an out-of-band link, or a body that is only a link, to an `https://` URL on one of `XMPP_FILE_URL_HOSTS` is a file. The bridge downloads it, up to the same cap, and uploads it to the channel (`files.getUploadURLExternal` and `files.completeUploadExternal`) with `File from <nick>`, or `<nick>: <caption>`, as its comment.
- The file shows as uploaded by the app, not under the sender's nick and avatar: Slack file uploads can't set those.
- Links to other hosts, files over the cap and files that fail are posted as an ordinary message with the link.

## Direct messages

- XMPP to Slack: a chat message to `<slack username>@<XMPP_COMPONENT_DOMAIN>` (with or without a resource) reaches that person as a DM from slackjaw, posted under the sender's bare address. Formatting and mentions convert as in rooms.
- Slack to XMPP: a person's message in their DM with slackjaw goes, from their own address, to the XMPP address that last messaged them through slackjaw or that they last wrote to.
- To write to someone else, start the message with their address and a colon: `zach@chat.example.org: lunch?` (a leading `@` is fine). Later messages keep going to that address until someone else messages them.
- A DM to slackjaw before anyone has written, or to an address that isn't allowed, gets a short help reply.
- Only addresses on `XMPP_DIRECT_MESSAGE_DOMAINS` can message Slack people, and Slack people can only message those addresses. By default these are the domains of `XMPP_ROOM_OWNERS`; set it empty to turn direct messages off. Anyone else gets a `service-unavailable` error.
- An address that is no Slack person gets an `item-not-found` error. The bridge looks people up with `users.list`, and lists again at most once a minute for an unknown name or after a profile change.
- Chat states, receipts, errors and messages without a body are ignored, as are slackjaw's own posts.
- Files and other bots' `bot-<id>` addresses are not bridged in direct messages.
- Who each Slack person last talked to is saved in `direct-messages.json`, next to the state file.

## Which channels are bridged

- Every public channel. The bot joins each one at startup and each new one when it is created.
- Every private channel a person invites the bot to.
- When the bot is added to a channel that has no bridge yet, it creates one.

Each bridge is one room, named after the channel when the bridge was made: `#general` becomes `general@<XMPP_MUC_SERVICE>`.

- If that room already exists and the bridge did not create it, the bridge uses `general-<channel id>` instead. It never takes over a room it did not create.
- A channel name that is not a valid room address (non-Latin, for example) uses the channel ID.
- New rooms are persistent and archived (MAM), with the visibility of their channel (see [Room visibility](#room-visibility)). Each `XMPP_ROOM_OWNERS` JID becomes an owner and gets an invite.
- A rename changes only the room title. A room address never changes.
- Archiving, deleting or removing the bot from a channel stops its bridge. The room and its history stay. Unarchiving or inviting the bot again resumes it in the same room.
- The bot does not rejoin a public channel someone removed it from. Invite it again to resume.

## Room visibility

Each room the bridge created follows its Slack channel:

| Slack channel | XMPP room                                                                                                                 |
| ------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Public        | Listed in the room directory (`disco#items` of the MUC service), open to anyone on the server, archive readable by anyone |
| Private       | Hidden, members-only, archive readable by members only                                                                    |

- In both, the archive (MAM) is on and the `XMPP_ROOM_OWNERS` stay owners.
- Members of a private room are the owners and the puppets of the Slack people who have spoken there. A person who leaves the private Slack channel leaves the room and stops being a member. They become one again when they next speak there.
- When a channel is made private, the room becomes hidden and members-only. XMPP users who are not owners or members are removed from it, and the puppets in the room stay. When a channel is made public, the room is listed and opened, and its whole archive, including the time it was private, becomes readable by anyone, as the channel's history does in Slack.
- The bridge learns of conversions from the message Slack posts in the channel (`channel_convert_to_private`, `channel_convert_to_public`). At startup it reads each channel's visibility again and corrects any room that does not match, so it also catches conversions missed while it was down, and rooms created before it recorded visibility. A room whose visibility is unknown is recreated as private.
- "Anyone on the server" means any account on the XMPP server's own domains while federation is off. With federation on, a public room would be open to the whole XMPP network.
- `XMPP_ROOM` is left as it is.

The bridges are saved in a JSON state file, keyed by Slack channel ID. If the file can't be read, the bridge stops instead of starting over, because starting over would create a second room for every channel.

## Message IDs

The bridge remembers which Slack message is which room message, so that later features can say which message a reply, reaction or edit refers to on the other side. Each pair is a Slack channel and message timestamp (`ts`) and the room's message ID: the [XEP-0359](https://xmpp.org/extensions/xep-0359.html) `<stanza-id>` the room adds when it archives a message.

- Slack to XMPP: the bridge sends each message with an `<origin-id>`, and reads the room's ID from the copy the room sends back to the sender.
- XMPP to Slack: the bridge reads the room's ID from the message it receives, and the Slack timestamp from `chat.postMessage`.
- A Slack message with files becomes several room messages. The pair uses the first one: the text, or the first file when there is no text.
- Files sent from XMPP to Slack are not remembered yet, since a Slack file upload doesn't return the message's `ts`.
- Only rooms that archive (MAM) give messages an ID. The bridge's own rooms do; a room like `XMPP_ROOM` may not, and then its messages are not remembered.
- The pairs are saved in `message-ids.json`, next to the state file. Each room keeps its last 2,000 messages. If the file can't be read, the bridge stops; delete the file to start without the pairs.

## Threads

Mostly bots read these rooms, so threads use the core XMPP `<thread>` element ([RFC 6121](https://datatracker.ietf.org/doc/html/rfc6121#section-5.2.5)), which any library can read and send. Replies ([XEP-0461](https://xmpp.org/extensions/xep-0461.html)) are added for people using ordinary clients.

Slack to XMPP:

- Every message carries a `<thread>`: the `ts` of its Slack thread's first message for a thread reply, or its own `ts` for a top-level message. A bot can start a Slack thread under any message by sending that `<thread>` back.
- A thread reply, including one also sent to the channel, is also a XEP-0461 reply to the thread's first message, with a one-line quote of it at the start of the body: `> Alice: Where shall we eat?`. A [XEP-0428](https://xmpp.org/extensions/xep-0428.html) fallback marks the quote, so clients that show replies hide it.
- If the room never gave the thread's first message an ID (see [Message IDs](#message-ids)), the reply carries only its `<thread>`.
- Files shared in a thread carry the thread's `<thread>` too, but no reply or quote.

XMPP to Slack:

- A XEP-0461 reply to a bridged message goes to that message's Slack thread, without its quote. Slack threads are one level deep, so a reply to a thread reply goes to the same thread.
- Otherwise, a `<thread>` that is the `ts` of a message in that channel goes to that message's thread.
- Files follow the same rules, so a file sent as a reply is uploaded into the thread.
- Anything else goes to the channel. A reply to a message the bridge doesn't know keeps its quote, so its context isn't lost.
- The `<thread>` of a message from XMPP is the sender's own; the bridge does not tell XMPP the Slack `ts` it got. To start a Slack thread under a message from XMPP, reply to it with XEP-0461.

## Reactions

Reactions go both ways as [XEP-0444](https://xmpp.org/extensions/xep-0444.html) reactions, on messages the bridge has an ID pair for (see [Message IDs](#message-ids)). Reactions on any other message stay on their side.

- Slack to XMPP: when a Slack person adds or removes a reaction, their puppet sends their whole current set of reactions on that message, read back with `reactions.get`. The room message is named by its room `<stanza-id>`, as XEP-0444 asks for in group chats.
- Slack emoji become Unicode emoji, skin tones included. Custom Slack emoji have no Unicode form, and XEP-0444 reactions must be emoji, so they are left out of the set. A set of only custom emoji is sent as an empty set.
- XMPP to Slack: the bot adds and removes Slack reactions as each XMPP sender changes their set. Slack shows them all as the bot's, so an emoji several XMPP senders chose shows once, and the bot only removes it when none of them still has it. Senders are told apart by the room's occupant ID ([XEP-0421](https://xmpp.org/extensions/xep-0421.html)), else their real JID, else their nick.
- Emoji with no Slack name, and anything that is not one emoji, are skipped and logged.
- Reactions in room history are skipped, as are reactions to a message's own `id` instead of its room ID.
- The bridge keeps each XMPP sender's set in memory for the last 5,000 messages reacted to. After a restart, a sender who only takes back a reaction they gave earlier leaves the bot's reaction on Slack.

## Catching up after downtime

Messages sent while the bridge was stopped or disconnected are relayed when it is back, oldest first, each once.

- For each bridge, the bridge remembers the last Slack message and the last room message it handled, in `catch-up.json` next to the state file. A bridge it has never seen starts from now, so a new bridge never replays old history.
- Slack to XMPP: on startup and whenever Socket Mode reconnects, the bridge reads the channel's history since its last message (`conversations.history`), plus new replies in the threads it finds there (`conversations.replies`).
- XMPP to Slack: on startup and whenever the component reconnects, once the bridge is back in its rooms, it reads each room's archive ([XEP-0313](https://xmpp.org/extensions/xep-0313.html) MAM) back to the last message it handled.
- A message whose relay failed holds that side's position, and the next reconnect of either side catches up from there. A Slack message sent while only XMPP was down is relayed once XMPP is back.
- Caught-up messages go through the same path as live ones (mentions, formatting, puppets, other bots, files and threads), and skip anything the bridge already relayed. Reactions in the room archive are skipped, not posted as text. Live messages wait until the catch-up for their bridge is done, so the order holds.
- In XMPP, a caught-up Slack message carries a [XEP-0203](https://xmpp.org/extensions/xep-0203.html) `<delay>` with its Slack time, so clients show when it was sent.
- In Slack, a caught-up room message starts with its time, `[today 9:05 AM]`, which Slack shows in each reader's time zone. A caught-up file upload has no time.
- It goes back at most `SLACKJAW_CATCH_UP_HOURS` (default 24) and relays at most `SLACKJAW_CATCH_UP_MESSAGES` (default 100) per side per bridge, the newest ones, and logs a warning when it skips older ones. `SLACKJAW_CATCH_UP_MESSAGES=0` turns catching up off.
- Reading a room archive needs MAM on the room. The bridge's own rooms have it. In a room it only joined, such as `XMPP_ROOM`, ejabberd lets any occupant of an open room read the archive, and only members of a members-only room.
- If `catch-up.json` can't be read, the bridge stops; delete the file to start from now.

## Setup

1. Create the Slack app from [manifest.json](./manifest.json), or let `slack run` create it. After a scope change, reinstall the app. The manifest cannot set the app icon: upload [assets/icon.png](./assets/icon.png) by hand under Basic Information, Display Information.
2. On the XMPP server, add a component listener for the bridge's domain with a shared secret, and let that domain create rooms on the MUC service and use HTTP File Upload. ejabberd's `mod_http_upload` only allows local users by default, and the component's addresses are not local users. For ejabberd:

   ```yaml
   listen:
     - port: 5347
       ip: "127.0.0.1"
       module: ejabberd_service
       hosts:
         "user.chat.example.org":
           password: "<shared secret>"
   acl:
     slackjaw:
       server:
         - "user.chat.example.org"
   access_rules:
     muc_create:
       - allow: local
       - allow: slackjaw
     upload:
       - allow: local
       - allow: slackjaw
   modules:
     mod_http_upload:
       put_url: "https://@HOST@/upload"
       access: upload
   ```

3. Put the variables below in `.env`. `slack run` supplies the two Slack tokens itself.

| Variable                       | Example                                                                                     |
| ------------------------------ | ------------------------------------------------------------------------------------------- |
| `SLACK_BOT_TOKEN`              | `xoxb-…` (only for `pnpm start`)                                                            |
| `SLACK_APP_TOKEN`              | `xapp-…`, scope `connections:write` (only for `pnpm start`)                                 |
| `XMPP_COMPONENT_SERVICE`       | `xmpp://127.0.0.1:5347` (default)                                                           |
| `XMPP_COMPONENT_DOMAIN`        | `user.chat.example.org`                                                                     |
| `XMPP_COMPONENT_PASSWORD_FILE` | Default: the systemd credential `component-password`. Or set `XMPP_COMPONENT_PASSWORD`      |
| `XMPP_NICK`                    | `slack` (default), the bridge's own nick in each room                                       |
| `XMPP_MUC_SERVICE`             | `muc.chat.example.org`                                                                      |
| `XMPP_ROOM_OWNERS`             | `you@chat.example.org,other@chat.example.org`                                               |
| `XMPP_AVATAR_URL_BASE`         | Optional. `https://chat.example.org/avatar`; serves `/<bare JID>` as that account's avatar  |
| `XMPP_AVATAR_DOMAINS`          | Optional. `chat.example.org`; senders from these domains get their avatar in Slack          |
| `XMPP_DIRECT_MESSAGE_DOMAINS`  | Optional. `chat.example.org`; who may DM Slack people. Default: room owners' domains        |
| `SLACKJAW_MAX_FILE_MB`         | Optional. `25` (default), the largest file bridged in either direction                      |
| `XMPP_UPLOAD_SERVICE`          | Optional. `upload.chat.example.org`; default: found by service discovery                    |
| `XMPP_FILE_URL_HOSTS`          | Optional. `chat.example.org`; links to these hosts from XMPP are uploaded to Slack as files |
| `SLACKJAW_STATE_FILE`          | default: `$STATE_DIRECTORY/bridges.json`, or `./bridges.json`                               |
| `SLACKJAW_CATCH_UP_HOURS`      | `24` (default), how far back to catch up after downtime                                     |
| `SLACKJAW_CATCH_UP_MESSAGES`   | `100` (default), most messages caught up per side per bridge; `0` turns it off              |
| `SLACK_BRIDGE_CHANNEL`         | Optional. With `XMPP_ROOM`, bridges this channel to an existing room                        |
| `XMPP_ROOM`                    | Optional. `bridge@conference.chat.example.org`; the bridge never reconfigures it            |
| `SLACKJAW_TIME_ZONE`           | `UTC` (default), or an IANA zone such as `Australia/Perth`, for dates from Slack            |
| `SLACK_NO_BROADCAST_CHANNELS`  | Optional. `C0123,C0456`; channels where `@here` and `@channel` from XMPP stay plain text    |

## Run

```sh
slack run      # development, with the Slack CLI
pnpm build && pnpm start
pnpm test      # build, lint, tests
nix build      # the package, as naboo runs it
```

## Layout

- `app.ts`: loads the saved bridges, joins their rooms, starts the Bolt app, then catches up with Slack channels and missed messages.
- `bridge/bridges.ts`: which channel goes to which room, and creating, renaming and stopping bridges.
- `bridge/reconcile.ts`: the startup catch-up: join public channels, bridge every channel the bot is in, match room visibility, stop bridges for channels it left.
- `bridge/visibility.ts`: the room settings for public and private channels, and Slack's conversion messages.
- `bridge/xmpp-rooms.ts` and `bridge/muc-stanzas.ts`: the XMPP component connection, room joins and room setup.
- `bridge/puppets.ts`: the XMPP address and nick of each Slack person, and joining them to rooms.
- `bridge/avatars.ts` and `bridge/vcard-stanzas.ts`: Slack profile pictures as XMPP avatars.
- `bridge/state-store.ts`: the state file.
- `bridge/message-ids.ts` and `bridge/stanza-ids.ts`: which Slack message is which room message, and the message IDs in stanzas.
- `bridge/relay.ts`: which messages to relay, and which Slack posts are the bridge's own.
- `bridge/message-text.ts`: readable text from Slack Block Kit blocks and attachments.
- `bridge/mentions.ts`: mentions, broadcasts, user groups, channels and links in both directions.
- `bridge/slack-dates.ts`: Slack dates (`<!date^…>`) in the configured time zone.
- `bridge/user-groups.ts`: the cached list of Slack user groups.
- `bridge/slack-files.ts`, `bridge/http-upload.ts` and `bridge/file-stanzas.ts`: Slack files to XMPP HTTP File Upload.
- `bridge/xmpp-files.ts`: XMPP file links to Slack uploads.
- `bridge/downloads.ts`: size-capped downloads.
- `bridge/direct-messages.ts`, `bridge/direct-stanzas.ts` and `bridge/direct-partners.ts`: direct messages, their stanzas, and who each Slack person last talked to.
- `bridge/slack-people.ts`: finding a Slack person from their XMPP address.
- `bridge/threads.ts`: threads and replies in both directions.
- `bridge/reactions.ts`: XEP-0444 reaction stanzas, emoji names in both directions, and each XMPP sender's reactions.
- `listeners/reactions/`: Slack reaction events to XMPP, and XMPP reactions to Slack.
- `bridge/catch-up.ts` and `bridge/positions.ts`: catching up after downtime, and the last message handled per bridge.
- `bridge/mam-stanzas.ts` and `bridge/slack-history.ts`: reading the room archive and the Slack history.
- `bridge/relay-to-slack.ts`: posting room messages to Slack.
- `bridge/mentions.ts`: mentions, channels and links in both directions.
- `bridge/formatting.ts` and `bridge/emoji.ts`: bold, italics, strikethrough, code, quotes and emoji in both directions.
- `listeners/messages/relay-to-xmpp.ts`: the Slack message listener.
- `listeners/channels/index.ts`: Slack channel events.
- `listeners/direct-messages/index.ts`: Slack DMs to slackjaw.
- `assets/icon.png`: the Slack app icon.

## Not done yet

- Edits and deletes are not relayed.
- Catching up reads replies only in threads whose root is in the history it reads, and does not catch up edits, deletes or reactions.
- Direct messages from XMPP show the app icon, not the sender's avatar.
- Formatting is read from a Slack message's mrkdwn text, not its rich text blocks, so text a person typed with formatting turned off can arrive styled.
