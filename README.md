# slackjaw

A Slack ↔ XMPP bridge. It runs as an XMPP component and gives every Slack channel its bot can see its own MUC room, with each Slack person speaking from their own XMPP address.

## Features

- Every public channel, and every private channel the bot is invited to, bridged to its own room, both ways
- Public channels become open, listed rooms; private channels become hidden, members-only rooms
- One XMPP address per Slack person and per Slack bot, with their name and profile picture
- XMPP senders' avatars shown on their messages in Slack
- Mentions, `@here`/`@channel`, user groups, channel links and dates translated both ways
- Typed `@nick` of people on XMPP in Slack, and optional slash commands that message XMPP addresses such as bots
- Bold, italics, strikethrough, code, quotes and emoji translated both ways, as XMPP Message Styling or, for bots, Markdown
- Long XMPP messages split into several Slack messages, keeping code blocks, links and mentions intact
- Threads, as `<thread>` IDs, and XEP-0461 replies from XMPP
- Reactions (XEP-0444)
- `/me` actions, and the channel topic as the room subject, both ways
- Optional notices in Slack when people join or leave a room on XMPP
- Edits and deletes (XEP-0308 corrections, XEP-0424 retractions and XEP-0425 moderation)
- Files and images, through XMPP HTTP File Upload
- Direct messages between XMPP addresses and Slack people
- Messages from other Slack bots and integrations, including Block Kit and attachments
- Catching up on messages missed while the bridge was down

## Docs

- [Setup](docs/setup.md): the Slack app, the XMPP server, configuration and running it
- [Features](docs/features.md): how each feature behaves, in detail
- [Development](docs/development.md): code layout and known gaps
