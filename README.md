# slackjaw

A Slack ↔ XMPP bridge. It runs as an XMPP component and gives every Slack channel its bot can see its own MUC room, with each Slack person speaking from their own XMPP address.

## Features

- **Channels:** every public channel, and every private channel the bot is invited to, gets its own room. Private channels stay private.
- **People:** each Slack person (and Slack bot) gets their own XMPP address, name and avatar. XMPP people show with their avatars in Slack.
- **Messages, both ways:** mentions, formatting, emoji, threads, reactions, edits, deletes, files, `/me` and channel topics.
- **Direct messages** between Slack people and XMPP addresses.
- **XMPP bots:** `/slackjaw bots` in Slack creates bot accounts and lets them into channels.
- **Catch-up:** messages sent while the bridge was down are relayed when it comes back.

## Docs

- [Setup](docs/setup.md): the Slack app, the XMPP server, configuration and running it
- [Features](docs/features.md): how each feature behaves, in detail
- [Development](docs/development.md): code layout and known gaps
