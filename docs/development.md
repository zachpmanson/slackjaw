# Development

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
- `bridge/xmpp-files.ts` and `bridge/file-shares.ts`: XMPP file links to Slack uploads, their captions, and where Slack posted each upload.
- `bridge/downloads.ts`: size-capped downloads.
- `bridge/direct-messages.ts`, `bridge/direct-stanzas.ts` and `bridge/direct-partners.ts`: direct messages and their files, threads, edits, deletes and reactions, their stanzas and refusals, and who each Slack person last talked to.
- `bridge/direct-conversations.ts`: the message-ID map key of each direct conversation.
- `listeners/direct-messages/relay-to-slack.ts`: direct messages, corrections, retractions and reactions from XMPP to Slack, through the room relays.
- `bridge/slack-people.ts`: finding a Slack person from their XMPP address.
- `bridge/threads.ts`: threads in both directions, and XEP-0461 replies from XMPP.
- `bridge/slack-metadata.ts`: the `urn:slackjaw:slack:0` element naming the Slack message, sender and thread of each stanza from Slack, and dropping it from stanzas from XMPP.
- `bridge/reactions.ts`: XEP-0444 reaction stanzas, emoji names in both directions, and each XMPP sender's reactions.
- `listeners/reactions/`: Slack reaction events to XMPP, and XMPP reactions to Slack.
- `bridge/edits.ts`: XEP-0308 correction and XEP-0424/XEP-0425 retraction stanzas, and who sent a room message.
- `listeners/messages/edits-to-xmpp.ts`: Slack edits and deletes to XMPP corrections and retractions.
- `bridge/retractions-to-slack.ts`: XMPP retractions and moderation to `chat.delete`. Corrections are in `bridge/relay-to-slack.ts`.
- `bridge/catch-up.ts` and `bridge/positions.ts`: catching up after downtime, and the last message handled per bridge.
- `bridge/mam-stanzas.ts` and `bridge/slack-history.ts`: reading the room archive and the Slack history.
- `bridge/relay-to-slack.ts`: posting room messages to Slack.
- `bridge/split-message.ts`: splitting long Slack text into several messages.
- `bridge/utf8-reads.ts`: decoding XMPP input as one UTF-8 stream; `@xmpp/connection` 0.14 decodes each socket read alone and garbles a character split between two reads.
- `bridge/formatting.ts` and `bridge/emoji.ts`: bold, italics, strikethrough, code, quotes and emoji in both directions.
- `bridge/markdown.ts` and `bridge/xmpp-format.ts`: reading and writing Markdown on the XMPP side, and the `SLACKJAW_XMPP_FORMAT` setting.
- `listeners/messages/relay-to-xmpp.ts`: the Slack message listener.
- `listeners/channels/index.ts`: Slack channel events.
- `listeners/direct-messages/index.ts`: Slack DMs to slackjaw, their edits, deletes and reactions.
- `bridge/address-commands.ts` and `listeners/commands/`: the configured slash commands for XMPP addresses.
- `bridge/bot-access.ts` and `bridge/bot-store.ts`: which bots may read which bridged rooms, their room memberships and invites, and `bots.json`.
- `bridge/bot-accounts.ts`, `bridge/xmpp-admin-api.ts` and `bridge/bot-avatars.ts`: creating, resetting and deleting bot accounts through ejabberd's HTTP API, and their avatars.
- `bridge/bot-names.ts`, `bridge/bot-commands.ts`, `bridge/bot-views.ts` and `listeners/commands/bots.ts`: `/slackjaw bots`, who may use it, and its modals.
- `bridge/typed-nicks.ts`: typed `@nick` and `nick:` of people on XMPP in Slack messages.
- `bridge/actions.ts`: `/me` actions in both directions.
- `bridge/topics.ts`, `bridge/subjects.ts` and `listeners/topics/`: the channel topic and the room subject, and telling a subject change from the subject sent on join.
- `bridge/join-part.ts`: the optional join and leave notices.
- `assets/icon.png`: the Slack app icon.

## Not done yet

- Catching up does not catch up reactions, room retractions, or Slack edits and deletes outside recently active threads. It misses edits by apps that update their messages with `chat.update`, which leaves no `edited` time.
- Direct messages from XMPP show the app icon, not the sender's avatar.
- Formatting is read from a Slack message's mrkdwn text, not its rich text blocks, so text a person typed with formatting turned off can arrive styled.
