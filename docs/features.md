# Features

How each part of the bridge behaves, in detail.

## How it connects to XMPP

slackjaw is an XMPP component ([XEP-0114](https://xmpp.org/extensions/xep-0114.html)), not a client. The XMPP server gives it a domain of its own, `XMPP_COMPONENT_DOMAIN`, and it can send as any address on that domain without accounts.

- The bridge itself is the bare domain. It creates, configures and owns the rooms.
- Each Slack person is `<slack username>@<domain>`. A username that is not a valid address uses the Slack user ID.
- A person joins a room the first time they speak in its channel. In rooms the bridge owns, the bridge makes them a member first.
- ejabberd gives every address on the domain the domain's own affiliation in a room, unless that address has one of its own. So a person can always join a room the bridge itself can join, and making them a member only puts them on the member list. ejabberd refuses that with `not-allowed` ("Changing role/affiliation is not allowed") where the bridge is not an owner (such as `XMPP_ROOM`), where it is only an admin, and where it is the room's only owner because `XMPP_ROOM_OWNERS` is empty. In that last case each person counts as the last owner, which ejabberd won't demote. The bridge logs `Unable to make … a member` and the person joins anyway.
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
| typed `@slippy` or `slippy:`     | unchanged, with a reference to `slippy`'s address when someone on XMPP is in the room under that nick                           |

- People on XMPP aren't Slack accounts, so Slack never offers them in its `@` list and a typed `@slippy` arrives as plain text. The bridge matches `@` and a nick anywhere, and a nick followed by `:` or `,` at the start of the message, against the nicks of the people on XMPP in that room, ignoring case, longest nick first. Slack people's nicks are never matched this way. The text stays as typed.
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

`SLACKJAW_XMPP_FORMAT` sets how the XMPP side writes formatting: `styling` (the default) for XMPP [Message Styling (XEP-0393)](https://xmpp.org/extensions/xep-0393.html), or `markdown` for rooms where mostly bots, such as LLM agents, read and write [Markdown](#markdown). Mentions, broadcasts, user groups, channel links, dates, replies and threads work the same either way, and XEP-0372 references point at the right characters.

### Message Styling

Slack mrkdwn and XEP-0393 use the same markers, so most formatting passes through unchanged:

| Slack                            | XMPP                                                       |
| -------------------------------- | ---------------------------------------------------------- |
| `*bold*`                         | `*bold*`                                                   |
| `_italic_`                       | `_italic_`                                                 |
| `~strike~`                       | `~strike~`                                                 |
| `` `code` ``                     | `` `code` ``                                               |
| ` ```code``` `, fences anywhere  | ` ``` ` on its own line, the code, then ` ``` ` on its own |
| `> quote`, `>>> rest of message` | `> quote` on each line                                     |
| `:tada:`                         | 🎉. Custom and unknown emoji stay `:name:`                 |

The bridge never changes the characters of a message: mostly bots read these rooms, and a command, glob or ID must arrive exactly as sent. The one exception is the ` ``` ` it adds where it [splits a long message](#long-messages) inside a code block. Where the two sides disagree about styling, it can only choose where markers go:

- Slack styles a span after punctuation, as in `(*bold*)`. XMPP only starts a span at the start of a line, after a space, or right after another opening marker. Such a span reaches XMPP with its markers as plain text.
- XMPP lets a word continue right after a closing marker (`*bold*er`). Slack does not. Such a span reaches Slack with its markers as plain text.
- Text one side shows plainly can show styled on the other. `use *args and **kwargs` is plain in Slack but partly bold in XMPP, and a literal `> ` at the start of a Slack quote line shows as a nested XMPP quote. Neither side has an escape character, so the text goes through as written.
- Neither side styles across lines or inside code.
- Slack quotes don't nest. Deeper XMPP quote levels show as `>` inside a Slack quote.
- Text after the opening ` ``` ` of an XMPP code block (a language hint) is dropped. A code block without a closing ` ``` ` ends with the message, as in XMPP.

### Markdown

With `SLACKJAW_XMPP_FORMAT=markdown`, the bridge reads XMPP messages as [CommonMark](https://spec.commonmark.org/) with GitHub's strikethrough, and writes Slack messages to XMPP as Markdown.

| XMPP Markdown                                | Slack                                                    |
| -------------------------------------------- | -------------------------------------------------------- |
| `**bold**`, `__bold__`                       | `*bold*`                                                 |
| `*italic*`, `_italic_`                       | `_italic_`                                               |
| `~~strike~~`, `~strike~`                     | `~strike~`                                               |
| `` `code` ``                                 | `` `code` ``                                             |
| ` ```lang ` or `~~~` fences                  | ` ``` ` fences; the language is dropped                  |
| `> quote`, `> > nested`                      | `> quote`; deeper levels show as `>` inside the quote    |
| `[text](https://…)`, `![alt](https://…)`     | `<https://…\|text>`                                      |
| `<https://…>`, `<me@example.org>`            | `<https://…>`, `<mailto:me@example.org\|me@example.org>` |
| `# Heading` to `###### Heading`              | `*Heading*` on its own line                              |
| `- item`, `* item`, `+ item`                 | `• item`, keeping the indent; `1. item` stays as it is   |
| `\*`, `\_`, `\#` and other backslash escapes | the character itself                                     |

| Slack                        | XMPP Markdown                                                                                                   |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `*bold*`                     | `**bold**`                                                                                                      |
| `_italic_`                   | `*italic*`, which works inside a word, unlike `_`                                                               |
| `~strike~`                   | `~~strike~~`                                                                                                    |
| `` `code` ``, ` ```code``` ` | `` `code` ``, and ` ``` ` fences on their own lines                                                             |
| `> quote`                    | `> quote`                                                                                                       |
| `<https://…\|text>`          | `[text](https://…)`, or `text (https://…)` where the text has `[` or `]` or the URL can't go in a Markdown link |
| `<https://…>`                | `https://…`                                                                                                     |
| `:tada:`                     | 🎉, outside code                                                                                                |

The same rule holds as for Message Styling: the bridge never changes the characters of a message's text, only the markers it translates.

- Text from Slack is not backslash-escaped. Bots read the raw text, so `snake_case`, `2*3*4` or `* not a list` arrive exactly as typed, even where a Markdown renderer would style them.
- Where Slack can't show a style Markdown can, such as `foo**bar**baz` in the middle of a word, the original Markdown markers reach Slack as plain text. A heading Slack can't make bold arrives as plain text.
- Slack has no escape character, so an escaped `\*not bold\*` reaches Slack as `*not bold*`, which Slack shows in bold.
- Nothing inside code, inline or fenced, is restyled or becomes a mention or link. Text in a link's label is plain text: an `@nick` there stays text.
- Bare URLs are left alone, so `_` and `*` in them never start a style. Other text is read as a Markdown renderer would read it: `__init__.py` outside code reaches Slack with `init` in bold.
- Styles don't span lines. Tables, HTML, setext (`===` underlined) headings, indented code blocks and reference-style links stay as text; `---` and `* * *` breaks stay as written.

XMPP's XHTML-IM (XEP-0071) is ignored; only the plain body is read and written.

## Long messages

Slack cuts a message's text after 40,000 characters without telling the sender, and shows text over 4,000 characters collapsed behind "Show more" ([`chat.postMessage`](https://docs.slack.dev/reference/methods/chat.postMessage)). XMPP has no such limit, so a message from XMPP whose Slack text is longer than `SLACKJAW_MESSAGE_LENGTH` (4,000 by default) is posted as several Slack messages, one after another, under the same nick and in the same thread. Direct messages and caught-up messages are split the same way.

- It splits at the last blank line that fits, if that leaves the part at least half full, else at the last line break. The line break itself is dropped; each Slack message starts on a new line anyway.
- A line longer than the limit is split at the limit, but never inside a mention, a link, a date, an emoji code or an escaped `&amp;`, `&lt;` or `&gt;`. A single one of those longer than the limit gets a part to itself, even if that part is over the limit.
- A split inside a code block closes the block with ` ``` ` at the end of one part and opens it again at the start of the next, so both parts show as code. A split right before the block's own closing ` ``` ` keeps that ` ``` ` in the first part, so no part is an empty code block.
- A caught-up message has its time only on the first part.
- Messages from XMPP are posted one at a time per channel, so another message never lands between the parts.
- A long message arrives from XMPP in several network reads. The bridge decodes them as one stream, so a character whose bytes fall on both sides of a read, such as an emoji or accented letter, arrives whole.
- Styling across a split, such as a bold span cut by a split inside a long line, shows as plain text with its markers.

Slack to XMPP needs no splitting: a Slack message is at most 40,000 characters, and ejabberd's limit on stanza size applies to what clients send, not to what the bridge's component connection sends.

## Actions (`/me`)

- Slack to XMPP: Slack's `/me waves` (a `me_message`) reaches the room from the sender's puppet as `/me waves`, the XMPP convention for actions ([XEP-0245](https://xmpp.org/extensions/xep-0245.html)). Mentions and formatting are converted as in any message.
- XMPP to Slack: a body that starts with `/me ` is posted under the sender's nick as `_waves_`, in italics, without the `/me`. Slack's own `chat.meMessage` can't post under another name, so it isn't used.
- Direct messages don't convert `/me`.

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
- The message text goes first, then one message per file whose body is the file's link, with an out-of-band link ([XEP-0066](https://xmpp.org/extensions/xep-0066.html)) so clients show it inline. When the message has text, each file's out-of-band link carries it as its `<desc>`, so a bot can read the caption with the file.
- A file over `SLACKJAW_MAX_FILE_MB` (default 25) is not downloaded. Its name and size go instead, as in `film.mov (40 MB, too large to bridge)`. A file that fails to download or upload goes as `report.pdf (3.1 MB, could not be bridged)`.
- The upload service is `XMPP_UPLOAD_SERVICE`, or the one found by service discovery on the server above the component domain (`chat.example.org` for `user.chat.example.org`).
- The XMPP server decides how long files live. Once it deletes one, the message still has its name in the link.

XMPP to Slack:

- A message with an out-of-band link, or a body that is only a link, to an `https://` URL on one of `XMPP_FILE_URL_HOSTS` is a file. The bridge downloads it, up to the same cap, and uploads it to the channel (`files.getUploadURLExternal` and `files.completeUploadExternal`) with `File from <nick>`, or `<nick>: <caption>`, as its comment.
- The caption is the out-of-band link's `<desc>`. Without one, it is the body without the link, and without a reply's quote.
- The file shows as uploaded by the app, not under the sender's nick and avatar: Slack file uploads can't set those.
- The bridge remembers the upload like a text message (see [Message IDs](#message-ids)), so replies and `<thread>`s put files in threads and messages in the file's thread (see [Threads](#threads)), and reactions, corrections of the caption and retractions reach the file (see [Reactions](#reactions) and [Edits and deletes](#edits-and-deletes)).
- Links to other hosts, files over the cap and files that fail are posted as an ordinary message with the link, which is added after the text when the body leaves it out. The first out-of-band link to each host not on `XMPP_FILE_URL_HOSTS` is logged (`Posting XMPP file links on <host> to Slack as links`), once per host while the bridge runs.
- `XMPP_FILE_URL_HOSTS` must list the host of every upload URL the XMPP server hands out. With ejabberd's `mod_http_upload` that is the host of `get_url`, which defaults to `put_url`; `@HOST@` in it becomes the virtual host of the account that asked for the slot. So with `put_url: "https://@HOST@/upload"` and two virtual hosts, list both.

## Direct messages

- XMPP to Slack: a chat message to `<slack username>@<XMPP_COMPONENT_DOMAIN>` (with or without a resource) reaches that person as a DM from slackjaw, posted under the sender's bare address. Formatting and mentions convert as in rooms.
- Slack to XMPP: a person's message in their DM with slackjaw goes, from their own address, to the XMPP address that last messaged them through slackjaw or that they last wrote to.
- To write to someone else, start the message with their address and a colon: `zach@chat.example.org: lunch?` (a leading `@` is fine). Later messages keep going to that address until someone else messages them.
- A DM to slackjaw before anyone has written, or to an address that isn't allowed, gets a short help reply.
- Only addresses on `XMPP_DIRECT_MESSAGE_DOMAINS` can message Slack people, and Slack people can only message those addresses. By default these are the domains of `XMPP_ROOM_OWNERS`; set it empty to turn direct messages off. Anyone else gets a `service-unavailable` error, also for a correction, retraction or reaction, and nothing of theirs reaches Slack. Edits, deletes and reactions on the Slack side are not sent to an address that is no longer allowed.
- An address that is no Slack person gets an `item-not-found` error. The bridge looks people up with `users.list`, and lists again at most once a minute for an unknown name or after a profile change.
- Other bots' `bot-<id>` addresses (see [Other bots](#other-bots)) can't be messaged: Slack gives one app no useful way to send a direct message to another app's bot. A chat message to one gets a `feature-not-implemented` error with the text `Slack bots can't receive direct messages`.
- Chat states, receipts, errors and messages without a body or an out-of-band link are ignored, as are slackjaw's own posts. Retractions and reactions are read even without a body.
- Threads, replies, edits, deletes and reactions work as in rooms (see [Threads](#threads), [Edits and deletes](#edits-and-deletes) and [Reactions](#reactions)). Each XMPP address a Slack person talks to is its own conversation within their one DM with slackjaw, and an XMPP message can only reply to, react to, correct or retract a message of its own conversation.
- Where a person's DM message goes doesn't depend on its thread: a thread reply in Slack goes to their current partner too, with its `<thread>`.
- Files go both ways, as in rooms (see [Files](#files)). XMPP to Slack: a file link on one of `XMPP_FILE_URL_HOSTS` is uploaded into the person's DM with `File from <sender's address>`, or `<sender's address>: <caption>`, as its comment; other links are posted as a message. Slack to XMPP: each file a person sends in their DM with slackjaw is uploaded with HTTP File Upload, asking for the slot as their address, and sent to their XMPP partner as a chat message with an out-of-band link, after the message text, which is also the link's `<desc>`. A file shared in a Slack thread carries the thread's `<thread>`. Files from either side are remembered like messages, so threads, reactions, and corrections and retractions from XMPP work on them. Files over `SLACKJAW_MAX_FILE_MB` or that fail go as their name and size.
- Who each Slack person last talked to is saved in `direct-messages.json`, next to the state file.

## Slash commands for XMPP addresses

A deployment can give XMPP addresses, such as bots, a Slack slash command each, with `SLACKJAW_ADDRESS_COMMANDS` (see [Setup](setup.md#slash-commands-for-xmpp-addresses)). None are set up by default. With `/slippy` set to `slippy@chat.example.org`:

- `/slippy hi` in a bridged channel shows in the channel as the person's message, under their name and picture, as `slippy: hi` (Slack doesn't show a slash command's text). Their puppet says the same in the room, with a [XEP-0372](https://xmpp.org/extensions/xep-0372.html) reference to `slippy@chat.example.org` on the leading nick, so bots that only read the body see they are addressed too. The nick is the address's nick in the room, or else its localpart. The message is remembered like any other (see [Message IDs](#message-ids)), so replies and reactions to it work.
- `/slippy hi` in a DM with slackjaw, or in a channel that isn't bridged, goes to `slippy@chat.example.org` as a direct message from the person's address, and shows as `slippy@chat.example.org: hi` in their DM with slackjaw. The reply comes back in that DM (see [Direct messages](#direct-messages)). In a channel that isn't bridged, only the person sees a short note saying where the reply will appear.
- `/slippy` with no text only shows the person which address it reaches, and whether that address is in this channel's room.
- If sending fails, only the person sees that it did.
- The bridge acknowledges each command at once and sends it after, within Slack's three seconds.

## XMPP bots

Slack workspace admins can create XMPP accounts for bots and let them into bridged rooms, including private ones, with `/slackjaw bots` (see [Setup](setup.md#xmpp-bots)). It is off until `SLACKJAW_BOT_DOMAIN` is set, and then `/slackjaw` says so.

- Only Slack workspace admins and owners (`users.info` `is_admin` or `is_owner`) and the users in `SLACKJAW_BOT_ADMINS` may use it. Everyone else gets a refusal only they see, which mentions whom to ask: the `SLACKJAW_BOT_ADMINS` users first, then the workspace admins and owners (`users.list`), at most ten.
- `/slackjaw bots create` opens a form: a username, which becomes `<username>@<SLACKJAW_BOT_DOMAIN>`; a password, generated (32 random characters) or typed in; the channels it may read, every bridged channel or only some; and an optional avatar. The username is 1 to 32 lowercase letters, digits, dots, hyphens and underscores, starting and ending with a letter or digit. A typed password is 12 to 256 characters, and Slack shows it as it is typed.
- slackjaw registers the account with ejabberd's `register` API command. The form then shows the address and password once, with a note to save the password: slackjaw does not keep it, and never posts it to a channel, a DM or its log. An address that is taken, or that the server refuses, shows as an error on the username.
- The avatar is a PNG, JPEG, GIF or WebP file of up to 512 KB. slackjaw downloads it with its bot token, checks its first bytes, and sets it as the account's vCard `PHOTO` with `set_vcard2`. If that fails, slackjaw tells the admin in its DM with them.
- `/slackjaw bots` (or `bots list`) lists the bots, with buttons to change a bot's channels, reset its password, remove its access, or delete its account. A reset password (`change_password`) shows once in the same way. Resetting and deleting are only offered for accounts slackjaw created, and deleting (`unregister`) also removes the bot's access.
- `/slackjaw bots add <address>` gives an existing account access to every bridged channel, and `/slackjaw bots add <address> here` to the current channel only. `/slackjaw bots remove <address>` takes the access away. The address must be on `SLACKJAW_BOT_DOMAIN` or an `XMPP_ROOM_MEMBER_DOMAINS` domain.
- `XMPP_ROOM_MEMBERS` lists bots with access to every bridged channel from the config. The list shows them, but they can only be changed in the config. A bot taken out of `XMPP_ROOM_MEMBERS` loses its access at the next start.
- With `SLACKJAW_BOT_FEED` set, slackjaw writes a JSON list of the bots that are in at least one bridged room to that path, at startup and whenever the bots change, so a Slack client can suggest them after `@`: `{"version": 1, "team": "T0123", "bots": [{"name": "pingbot", "jid": "pingbot@chat.example.org"}]}`. `name` is the address's localpart, and the list is sorted by it. `team` is the Slack workspace's ID. The file holds no channels, rooms or scopes, so it is safe to serve publicly. It is replaced in one step (written beside the path, then renamed) and is readable by everyone (mode `0644`).

Access to a room works like this:

- At startup, and whenever a bridge is created, resumed or its room is created again, slackjaw makes each bot whose channels include that channel a `member` of the room, with the same `muc#admin` request it uses for owners. It leaves a bot alone that already has `member`, `admin` or `owner`, and skips a bot that is banned (`outcast`) there.
- The first time a bot gets access to a room, the room sends it a mediated invite ([XEP-0045](https://xmpp.org/extensions/xep-0045.html#invite)) with the reason `slackjaw gave you access to Slack #<channel>`. It is not invited again.
- In a private channel, slackjaw posts `<address> can now read this channel through the XMPP bridge.` when a bot gets access, and `<address> can no longer read this channel through the XMPP bridge.` when it loses it. When a public channel is made private, it posts `<address> can read this channel through the XMPP bridge.` for each bot already in the room.
- Taking access away sets the bot's affiliation to `none`, but only in rooms where slackjaw made it a member and it still is one. A bot someone else made a member, or promoted since, keeps its affiliation. In a members-only room, ejabberd then removes the bot. If the server refuses, slackjaw keeps a note of the grant and tries again at the next start.
- The bots are saved in `bots.json`, next to the state file: each bot's address, its channels, whether slackjaw created it, and the rooms it was let into with whether slackjaw granted the membership. No passwords.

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

A room is only made public when Slack explicitly reports the channel as public (`is_private: false`). If Slack leaves the field out, an existing room keeps its current visibility and a new room is created hidden and members-only.

- In both, the archive (MAM) is on and the `XMPP_ROOM_OWNERS` stay owners.
- Members of a private room are the owners, the puppets of the Slack people who have spoken there, and the bots given access to it (see [XMPP bots](#xmpp-bots)). A person who leaves the private Slack channel leaves the room and stops being a member. They become one again when they next speak there.
- When a channel is made private, the room becomes hidden and members-only. XMPP users who are not owners or members are removed from it, and the puppets in the room stay. When a channel is made public, the room is listed and opened, and its whole archive, including the time it was private, becomes readable by anyone, as the channel's history does in Slack.
- The bridge learns of conversions from the message Slack posts in the channel (`channel_convert_to_private`, `channel_convert_to_public`). At startup it reads each channel's visibility again and corrects any room that does not match, so it also catches conversions missed while it was down, and rooms created before it recorded visibility. A room whose visibility is unknown is recreated as private.
- "Anyone on the server" means any account on the XMPP server's own domains while federation is off. With federation on, a public room would be open to the whole XMPP network.
- `XMPP_ROOM` is left as it is.

The bridges are saved in a JSON state file, keyed by Slack channel ID. If the file can't be read, the bridge stops instead of starting over, because starting over would create a second room for every channel.

## Topics and room subjects

The Slack channel topic and the room subject follow each other.

- Slack to XMPP: when someone changes the topic, the bridge sets the room subject to it, with mentions and channel links as names. A channel with no topic uses its purpose. Purpose changes only matter while there is no topic.
- XMPP to Slack: when an occupant other than the bridge and its puppets changes the subject, the bridge sets the Slack topic to it (`conversations.setTopic`), on one line and cut to Slack's 250 characters.
- The subject a room sends to everyone who joins is not a change, and neither are the bridge's own subject changes or Slack's message about the topic the bridge set, so nothing loops.
- When a bridge is made or resumed, and at every startup, the bridge compares the two. If they differ, the Slack topic (or purpose) wins, except that a channel with neither takes the room's subject instead of clearing it. Changes made on either side while the bridge was down are caught this way; when both sides changed, Slack's wins.
- The bridge only sets the subject of rooms it created. In `XMPP_ROOM` it only copies the subject to the channel.

## Join and leave notices

With `SLACKJAW_SHOW_JOIN_PART=on`, the bridge posts a small context line such as `alice joined the room` in the channel when someone joins or leaves its room on XMPP. It is off by default, because it is noisy in busy rooms.

- Only people on XMPP count. The bridge and the puppets of Slack people are skipped, as are nick changes, status changes, and the people already in the room when the bridge joins it, including after a reconnect.
- Notices wait `SLACKJAW_JOIN_PART_DELAY` seconds (default 30). Everyone who joined or left a room in that time goes in one notice, as in `alice and bob joined and carol left the room`, and someone who leaves and comes back in that time (a flapping client) is not mentioned at all. A reconnect storm becomes at most one notice per room per delay.
- Someone who left while the bridge was disconnected is not announced.
- Slack people joining or leaving a channel are not announced in the room: their puppets join the room when they first speak, which XMPP clients already show.

## Message IDs

The bridge remembers which Slack message is which room message, so that later features can say which message a reply, reaction or edit refers to on the other side. Each pair is a Slack channel and message timestamp (`ts`) and the room's message ID: the [XEP-0359](https://xmpp.org/extensions/xep-0359.html) `<stanza-id>` the room adds when it archives a message.

- Slack to XMPP: the bridge sends each message with an `<origin-id>`, and reads the room's ID from the copy the room sends back to the sender. It also keeps the message's own `id` (the same as its `<origin-id>`), which corrections refer to.
- XMPP to Slack: the bridge reads the room's ID from the message it receives, and the Slack timestamp from `chat.postMessage`. It also keeps the message's own `id` and its `<origin-id>`, whichever it has, and who sent it (see [Edits and deletes](#edits-and-deletes)).
- A reply, `<thread>`, reaction, correction or retraction from XMPP may name a bridged message by any XMPP ID the bridge keeps for it: its room `<stanza-id>`, its own `id` or its `<origin-id>`. Pairs saved before the bridge kept both of a message's own IDs have only its `id` (else its `<origin-id>`), and are found by that one.
- A Slack message with files becomes several room messages. The pair uses the first one: the text, or the first file when there is no text.
- A long room message split into several Slack messages (see [Long messages](#long-messages)) pairs with its first part. The later parts' `ts` are kept with it, so a reaction or thread on any part finds the room message, and a reply or reaction from XMPP goes on the first part.
- A file from XMPP pairs with the Slack message its upload posted, and the pair also keeps the Slack file's ID. Slack's upload API doesn't always say where it posted the file, so the bridge takes the `ts` from the file's shares in the `files.completeUploadExternal` response, else from Slack's `file_share` message event for the file, else from `files.info`, which it asks for up to 30 seconds. Until then the file has no pair, so a reaction, reply, correction or retraction sent in those seconds stays on XMPP. If Slack never says, the bridge logs `Slack never reported where it posted the file from <id>`.
- Only rooms that archive (MAM) give messages an ID. The bridge's own rooms do; a room like `XMPP_ROOM` may not, and then its messages are not remembered.
- [Direct messages](#direct-messages) have no room `<stanza-id>`, so their pairs use the chat message's own `id` (else its `<origin-id>`), and keep its `<origin-id>` too. Messages from Slack are sent with an `id` and the same `<origin-id>`. Each direct conversation, one Slack person's DM with slackjaw and one XMPP address, keeps its pairs apart from the others in that DM. A message sent with a slash command for an XMPP address pairs with its copy in the person's DM.
- The pairs are saved in `message-ids.json`, next to the state file. Each room and each direct conversation keeps its last 2,000 messages. If the file can't be read, the bridge stops; delete the file to start without the pairs.

## Threads

Mostly bots read these rooms, so threads use the core XMPP `<thread>` element ([RFC 6121](https://datatracker.ietf.org/doc/html/rfc6121#section-5.2.5)), which any library can read and send. From XMPP, replies ([XEP-0461](https://xmpp.org/extensions/xep-0461.html)) work too, for people using ordinary clients.

Slack to XMPP:

- Every message carries a `<thread>`: the `ts` of its Slack thread's first message for a thread reply, or its own `ts` for a top-level message. A bot can start a Slack thread under any message by sending that `<thread>` back.
- A thread reply, including one also sent to the channel, carries only its `<thread>`: no XEP-0461 reply, fallback or quote of the thread's first message. The same goes for direct messages.
- Files shared in a thread carry the thread's `<thread>` too.

XMPP to Slack:

- A XEP-0461 reply to a bridged message goes to that message's Slack thread, without the quote its [XEP-0428](https://xmpp.org/extensions/xep-0428.html) fallback marks. Slack threads are one level deep, so a reply to a thread reply goes to the same thread.
- Otherwise, a `<thread>` that is the `ts` of a message in that channel or DM goes to that message's thread. A Slack thread on a later part of a [split message](#long-messages) has that part's `ts`, so XMPP messages with it stay in that thread.
- Otherwise, a `<thread>` that is the XMPP ID of a bridged message in that room or direct conversation goes to that message's Slack thread: the thread it is a reply in, or else one under it. The ID may be the room's `<stanza-id>`, the message's own `id` or its `<origin-id>` (see [Message IDs](#message-ids)).
- Files follow the same rules, in rooms and direct messages, so a file sent as a reply, or with a `<thread>`, is uploaded into the thread. A bridged file is a bridged message too, so a `<thread>` or reply naming it goes to a thread under the file.
- Anything else goes to the channel. A reply to a message the bridge doesn't know keeps its quote, so its context isn't lost.
- The `<thread>` of a message from XMPP is the sender's own; the bridge does not tell XMPP the Slack `ts` it got. To start a Slack thread under a message from XMPP, a bot can send that message's room `<stanza-id>`, its own `id` or its `<origin-id>` as the `<thread>`, or reply to it with XEP-0461.

## Reactions

Reactions go both ways as [XEP-0444](https://xmpp.org/extensions/xep-0444.html) reactions, on messages the bridge has an ID pair for (see [Message IDs](#message-ids)). Reactions on any other message stay on their side.

- Slack to XMPP: when a Slack person adds or removes a reaction, their puppet sends their whole current set of reactions on that message, read back with `reactions.get`. The room message is named by its room `<stanza-id>`, as XEP-0444 asks for in group chats. In direct messages it is named by its own `id`, the one it was relayed with, and the reactions go as a chat message to the person's partner in that conversation.
- Slack emoji become Unicode emoji, skin tones included. Custom Slack emoji have no Unicode form, and XEP-0444 reactions must be emoji, so they are left out of the set. A set of only custom emoji is sent as an empty set.
- XMPP to Slack: the bot adds and removes Slack reactions as each XMPP sender changes their set. Slack shows them all as the bot's, so an emoji several XMPP senders chose shows once, and the bot only removes it when none of them still has it. Senders are told apart by the room's occupant ID ([XEP-0421](https://xmpp.org/extensions/xep-0421.html)), else their real JID, else their nick. A reaction may name the message by its room `<stanza-id>`, as XEP-0444 asks for in group chats, or by its own `id` or `<origin-id>`; in direct messages, by its `id` or `<origin-id>`. Reactions naming the same message by different IDs count as reactions on one message.
- Emoji with no Slack name, and anything that is not one emoji, are skipped and logged.
- In rooms, reactions in room history are skipped.
- The bridge keeps each XMPP sender's set in memory for the last 5,000 messages reacted to. After a restart, a sender who only takes back a reaction they gave earlier leaves the bot's reaction on Slack.

## Edits and deletes

Edits and deletes go both ways, on messages the bridge has an ID pair for (see [Message IDs](#message-ids)). Edits and deletes of any other message stay on their side; an XMPP correction of a message the bridge never relayed is not posted as a new message.

Slack to XMPP:

- An edit becomes a [XEP-0308](https://xmpp.org/extensions/xep-0308.html) correction from the author's puppet. Its `<replace>` names the original message's own `id`, as XEP-0308 asks, also for every later edit. The new text goes through the same mentions, formatting and thread conversion as a new message, so a corrected thread reply keeps its `<thread>`.
- A Slack change that is no edit, such as a link preview or a new reply count, is skipped. Bot posts count as edited whenever their text changes.
- A delete becomes a [XEP-0424](https://xmpp.org/extensions/xep-0424.html) retraction from the author's puppet, naming the room's `<stanza-id>`, as XEP-0424 asks for in group chats. In direct messages it names the message's own `id`. It carries a fallback body for clients without retractions. A thread's first message deleted under its replies, which Slack keeps as "This message was deleted.", is retracted too.
- Only the paired room message is corrected or retracted. For a Slack message with text and files, that is the text; the files stay. A message that was only files can be retracted, but not corrected.

XMPP to Slack:

- A correction updates the bot's Slack post with `chat.update`, through the same mentions and formatting conversion. It must come from the sender of the original: the same nick, and the same occupant ID ([XEP-0421](https://xmpp.org/extensions/xep-0421.html)) or else real JID when the room gives one. Corrections from anyone else are skipped and logged. The `<replace>` may name the original's own `id`, as XEP-0308 asks, its `<origin-id>` or its room `<stanza-id>`.
- A retraction by the original sender deletes the bot's Slack post with `chat.delete`. It may name the room's `<stanza-id>` or, as older clients do, the message's own `id` or `<origin-id>`. For a file, it also deletes the file with `files.delete`, so it no longer shows in the channel's files.
- In direct messages the sender is the bare address, so a correction or retraction must come from the address that sent the original. Only messages that came from XMPP can be corrected or retracted from XMPP; a Slack person's own DM messages stay.
- A message posted as several Slack messages (see [Long messages](#long-messages)) is corrected part by part. A longer correction posts the parts it now needs after them, and a shorter one deletes the parts it no longer needs. A retraction deletes every part.
- A moderator retraction ([XEP-0425](https://xmpp.org/extensions/xep-0425.html)), which the room sends from its own address, deletes the bot's Slack post, and its file, too. Slack only lets the bot delete its own posts, so moderating a message that came from Slack leaves it on Slack.
- A correction of a file changes its upload's comment to the new caption: the correction's `<desc>`, else its body without the file's link. The file itself stays; a correction can't replace it. A correction that adds a file to a text message is skipped.

Pairs saved by versions before this one have no message `id` or sender, so edits of those messages, and retractions by their XMPP senders, are skipped. Slack deletes and room moderation of them still go through.

The bridge's own corrections and retractions never come back: the room sends them back from a puppet's nick, which the bridge ignores, and Slack reports the bot's own `chat.update` and `chat.delete` as the bot's, which it ignores too.

## Slack metadata

Room nicks are Slack display names, which aren't unique and can change, and a bot in a room can't see a message's own Slack `ts`. So every stanza the bridge sends into a room for something done in Slack carries one element naming it in Slack:

```xml
<slack xmlns='urn:slackjaw:slack:0' channel='C0123' ts='1765000000.000200' thread='1765000000.000100' user='U0456' bot='B0789'/>
```

- `channel` and `ts`: the Slack channel and the message's `ts`.
- `thread`: the `ts` of its thread's first message, the same value as its `<thread>` (see [Threads](#threads)): its own `ts` for a top-level message.
- `user`: the sender's Slack user ID. `bot`: the `bot_id` when a bot or app sent it, left out otherwise. A bot's message has `user` too when Slack gives one, such as an app's bot user; a webhook post may have only `bot`.
- Messages and files: the text and each file of one Slack message all carry the same element. So do messages relayed while [catching up](#catching-up-after-downtime), and the room message for a [slash command for an XMPP address](#slash-commands-for-xmpp-addresses).
- Edits: the correction carries the edited message's `ts` and `thread`, and its author's `user`. Slack lets only the author edit a message.
- Reactions: the XEP-0444 stanza carries the reactor's `user` and the reacted message's `channel`, `ts` and `thread`.
- Retractions, subjects, join and leave notices and [direct messages](#direct-messages) don't carry it.
- The room archives the whole stanza, so a bot reading the room history (MAM) after a restart sees the element too.

The bridge drops a `urn:slackjaw:slack:0` element from every stanza it receives, so one sent from XMPP never counts as Slack's. It can't take the element out of what the room passes on to its other occupants or archives, though: anyone who can speak in a room can send one. A bot should only believe the element on a message from the bridge: from an occupant whose real JID is on `XMPP_COMPONENT_DOMAIN`. The rooms are semi-anonymous, so only moderators (room admins and owners) see real JIDs, live and in the archive.

## Catching up after downtime

Messages sent while the bridge was stopped or disconnected are relayed when it is back, oldest first, each once.

- For each bridge, the bridge remembers the last Slack message and the last room message it handled, in `catch-up.json` next to the state file. A bridge it has never seen starts from now, so a new bridge never replays old history.
- Slack to XMPP: on startup and whenever Socket Mode reconnects, the bridge reads the channel's history since its last message (`conversations.history`), plus new replies in the threads it finds there (`conversations.replies`).
- It also reads each recently active thread (`conversations.replies`): a thread where the bridge relayed a reply, from either side, in the last `SLACKJAW_CATCH_UP_THREAD_DAYS` (default 7) days, so replies to older threads posted while it was down reach the room too. Slack's bot tokens can't search messages, so this is one read per thread.
- In those threads, a Slack edit made while the bridge was down becomes an XMPP correction, and a deleted message, or a thread root left as "This message was deleted.", becomes a retraction, from the author's puppet as when live. A message counts as edited when its `edited` time is after the last Slack message or change the bridge handled. Messages relayed before slackjaw remembered their author aren't retracted this way.
- It reads at most 50 threads per bridge, the most recently active, and logs the threads it skipped. Thread reads share a budget of 50 a minute across all bridges, Slack's rate for `conversations.replies`, and wait when it runs out, which holds that bridge's live messages too.
- XMPP to Slack: on startup and whenever the component reconnects, once the bridge is back in its rooms, it reads each room's archive ([XEP-0313](https://xmpp.org/extensions/xep-0313.html) MAM) back to the last message it handled.
- A message whose relay failed holds that side's position, and the next reconnect of either side catches up from there. A Slack message sent while only XMPP was down is relayed once XMPP is back.
- Caught-up messages go through the same path as live ones (mentions, formatting, puppets, other bots, files and threads), and skip anything the bridge already relayed. Reactions and retractions in the room archive are skipped, not posted as text. Corrections in the room archive update Slack like live ones, when the archive tells the sender apart the same way. Live messages wait until the catch-up for their bridge is done, so the order holds.
- In XMPP, a caught-up Slack message carries a [XEP-0203](https://xmpp.org/extensions/xep-0203.html) `<delay>` with its Slack time, so clients show when it was sent.
- In Slack, a caught-up room message starts with its time, `[today 9:05 AM]`, which Slack shows in each reader's time zone. A caught-up file upload's comment starts with its time the same way.
- It goes back at most `SLACKJAW_CATCH_UP_HOURS` (default 24) and relays at most `SLACKJAW_CATCH_UP_MESSAGES` (default 100) per side per bridge, the newest ones, and logs a warning when it skips older ones. `SLACKJAW_CATCH_UP_MESSAGES=0` turns catching up off.
- Reading a room archive needs MAM on the room. The bridge's own rooms have it. In a room it only joined, such as `XMPP_ROOM`, ejabberd lets any occupant of an open room read the archive, and only members of a members-only room.
- If `catch-up.json` can't be read, the bridge stops; delete the file to start from now.
