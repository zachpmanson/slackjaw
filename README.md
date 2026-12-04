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

## XMPP extensions used

[XEP-0045](https://xmpp.org/extensions/xep-0045.html) Multi-User Chat ·
[XEP-0054](https://xmpp.org/extensions/xep-0054.html) vcard-temp ·
[XEP-0066](https://xmpp.org/extensions/xep-0066.html) Out of Band Data ·
[XEP-0114](https://xmpp.org/extensions/xep-0114.html) Component Protocol ·
[XEP-0153](https://xmpp.org/extensions/xep-0153.html) vCard-Based Avatars ·
[XEP-0203](https://xmpp.org/extensions/xep-0203.html) Delayed Delivery ·
[XEP-0245](https://xmpp.org/extensions/xep-0245.html) /me Command ·
[XEP-0308](https://xmpp.org/extensions/xep-0308.html) Last Message Correction ·
[XEP-0313](https://xmpp.org/extensions/xep-0313.html) Message Archive Management ·
[XEP-0359](https://xmpp.org/extensions/xep-0359.html) Stanza IDs ·
[XEP-0363](https://xmpp.org/extensions/xep-0363.html) HTTP File Upload ·
[XEP-0372](https://xmpp.org/extensions/xep-0372.html) References ·
[XEP-0393](https://xmpp.org/extensions/xep-0393.html) Message Styling ·
[XEP-0421](https://xmpp.org/extensions/xep-0421.html) Occupant Identifiers ·
[XEP-0424](https://xmpp.org/extensions/xep-0424.html) Message Retraction ·
[XEP-0425](https://xmpp.org/extensions/xep-0425.html) Moderated Message Retraction ·
[XEP-0428](https://xmpp.org/extensions/xep-0428.html) Fallback Indication ·
[XEP-0444](https://xmpp.org/extensions/xep-0444.html) Message Reactions ·
[XEP-0461](https://xmpp.org/extensions/xep-0461.html) Message Replies
