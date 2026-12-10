# Setup

1. Create the Slack app from [manifest.json](../manifest.json), or let `slack run` create it. After a scope change, reinstall the app. The manifest cannot set the app icon: upload [assets/icon.png](../assets/icon.png) by hand under Basic Information, Display Information.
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

| Variable                        | Example                                                                                                    |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `SLACK_BOT_TOKEN`               | `xoxb-…` (only for `pnpm start`)                                                                           |
| `SLACK_APP_TOKEN`               | `xapp-…`, scope `connections:write` (only for `pnpm start`)                                                |
| `XMPP_COMPONENT_SERVICE`        | `xmpp://127.0.0.1:5347` (default)                                                                          |
| `XMPP_COMPONENT_DOMAIN`         | `user.chat.example.org`                                                                                    |
| `XMPP_COMPONENT_PASSWORD_FILE`  | Default: the systemd credential `component-password`. Or set `XMPP_COMPONENT_PASSWORD`                     |
| `XMPP_NICK`                     | `slack` (default), the bridge's own nick in each room                                                      |
| `XMPP_MUC_SERVICE`              | `muc.chat.example.org`                                                                                     |
| `XMPP_ROOM_OWNERS`              | `you@chat.example.org,other@chat.example.org`                                                              |
| `XMPP_AVATAR_URL_BASE`          | Optional. `https://chat.example.org/avatar`; serves `/<bare JID>` as that account's avatar                 |
| `XMPP_AVATAR_DOMAINS`           | Optional. `chat.example.org`; senders from these domains get their avatar in Slack                         |
| `XMPP_DIRECT_MESSAGE_DOMAINS`   | Optional. `chat.example.org`; who may DM Slack people. Default: room owners' domains                       |
| `SLACKJAW_MAX_FILE_MB`          | Optional. `25` (default), the largest file bridged in either direction                                     |
| `XMPP_UPLOAD_SERVICE`           | Optional. `upload.chat.example.org`; default: found by service discovery                                   |
| `XMPP_FILE_URL_HOSTS`           | Optional. `chat.example.org`; links to these hosts from XMPP are uploaded to Slack as files                |
| `SLACKJAW_STATE_FILE`           | default: `$STATE_DIRECTORY/bridges.json`, or `./bridges.json`                                              |
| `SLACKJAW_CATCH_UP_HOURS`       | `24` (default), how far back to catch up after downtime                                                    |
| `SLACKJAW_CATCH_UP_MESSAGES`    | `100` (default), most messages caught up per side per bridge; `0` turns it off                             |
| `SLACKJAW_CATCH_UP_THREAD_DAYS` | `7` (default), days a thread stays active for catching up its replies, edits and deletes; `0` turns it off |
| `SLACK_BRIDGE_CHANNEL`          | Optional. With `XMPP_ROOM`, bridges this channel to an existing room                                       |
| `XMPP_ROOM`                     | Optional. `bridge@conference.chat.example.org`; the bridge never reconfigures it                           |
| `SLACKJAW_TIME_ZONE`            | `UTC` (default), or an IANA zone such as `Australia/Perth`, for dates from Slack                           |
| `SLACK_NO_BROADCAST_CHANNELS`   | Optional. `C0123,C0456`; channels where `@here` and `@channel` from XMPP stay plain text                   |
| `SLACKJAW_ADDRESS_COMMANDS`     | Optional. `/slippy=slippy@chat.example.org,/fox=fox@chat.example.org`; see below                           |
| `SLACKJAW_XMPP_FORMAT`          | `styling` (default, XEP-0393) or `markdown`; how XMPP messages write formatting                            |
| `SLACKJAW_MESSAGE_LENGTH`       | `4000` (default), up to `40000`; longer messages from XMPP are split into several in Slack                 |
| `SLACKJAW_SHOW_JOIN_PART`       | Optional. `on` posts joins and leaves on XMPP in Slack. Default: `off`                                     |
| `SLACKJAW_JOIN_PART_DELAY`      | `30` (default), seconds join and leave notices wait, to gather them into one                               |
| `SLACKJAW_BOT_DOMAIN`           | Optional. `chat.example.org`; turns on [XMPP bots](#xmpp-bots), created as `<name>@` this domain           |
| `SLACKJAW_XMPP_API_URL`         | With bots. `http://127.0.0.1:5280/api`, ejabberd's `mod_http_api`                                          |
| `SLACKJAW_XMPP_API_USER`        | With bots. `slackjaw-api@chat.example.org`, the account slackjaw calls the API as                          |
| `SLACKJAW_XMPP_API_PASSWORD`    | With bots. Default: the systemd credential `xmpp-api-password`; this variable otherwise                    |
| `SLACKJAW_BOT_ADMINS`           | Optional. `U0123,U0456`; Slack users besides workspace admins and owners who manage bots                   |
| `XMPP_ROOM_MEMBER_DOMAINS`      | Optional. `bots.example.org`; further domains bots may be on                                               |
| `XMPP_ROOM_MEMBERS`             | Optional. `pingbot@chat.example.org`; bots with access to every bridged channel                            |
| `SLACKJAW_BOT_FEED`             | Optional. `/run/slackjaw-bot-feed/bots.json`; publishes the bots' names ([format](features.md#xmpp-bots))  |

## Slash commands for XMPP addresses

`SLACKJAW_ADDRESS_COMMANDS` gives XMPP addresses a Slack slash command each, as comma-separated `/command=address` pairs ([how they behave](features.md#slash-commands-for-xmpp-addresses)). It is empty by default, and then the bridge handles no commands.

- Each address must be a bare address on an `XMPP_DIRECT_MESSAGE_DOMAINS` domain. The bridge refuses to start otherwise.
- The repository's [manifest.json](../manifest.json) has slackjaw's own `/slackjaw` command (see [XMPP bots](#xmpp-bots)) but no address commands, because which address commands exist is up to each deployment. `/slackjaw` can't be one of them. For every address command, add a matching entry to your own Slack app, under Slash Commands or in its manifest, then reinstall the app:

  ```json
  "features": {
    "slash_commands": [
      {
        "command": "/slippy",
        "description": "Message slippy on XMPP",
        "usage_hint": "[message]",
        "should_escape": false
      }
    ]
  }
  ```

  The commands in Slack and in `SLACKJAW_ADDRESS_COMMANDS` must match. Slack doesn't send a command it doesn't know, and the bridge ignores a command it isn't configured for. With Socket Mode, no request URL is needed.

## XMPP bots

`/slackjaw bots` lets Slack admins create XMPP bot accounts and let them into bridged rooms ([how it behaves](features.md#xmpp-bots)). It is off until `SLACKJAW_BOT_DOMAIN` is set. With it set, slackjaw also needs `SLACKJAW_XMPP_API_URL`, `SLACKJAW_XMPP_API_USER` and the API password, or it refuses to start. `XMPP_ROOM_MEMBERS` works without the rest.

slackjaw manages accounts through ejabberd's `mod_http_api`, as an ordinary account with only the commands it needs. `change_password` and `set_vcard2` come from `mod_admin_extra`. For ejabberd:

```yaml
listen:
  - port: 5280
    ip: "127.0.0.1"
    module: ejabberd_http
    request_handlers:
      "/api": mod_http_api
acl:
  slackjaw_api:
    user: "slackjaw-api@chat.example.org"
  loopback:
    ip:
      - 127.0.0.0/8
      - ::1/128
api_permissions:
  "slackjaw bots":
    from: mod_http_api
    who:
      access:
        allow:
          - acl: slackjaw_api
          - acl: loopback
    what:
      - register
      - unregister
      - change_password
      - set_vcard2
modules:
  mod_admin_extra: {}
```

- The conditions under one `allow` must all match, so only `slackjaw-api` calling from the same machine gets these commands.
- Create the API account with `ejabberdctl register slackjaw-api chat.example.org '<password>'`, and give slackjaw the password as the systemd credential `xmpp-api-password` (`LoadCredential=xmpp-api-password:/run/secrets/…`), or in `SLACKJAW_XMPP_API_PASSWORD`.
- A missing permission or module shows in Slack as "slackjaw's XMPP API user isn't allowed to do that". ejabberd answers `unknown_command` when `mod_admin_extra` isn't loaded or a command isn't in `what`.
- The bridge must own the rooms to grant memberships, as it does for every room it created. In `XMPP_ROOM` it can only grant them if it is an owner there.
- `/slackjaw` and the modals need the slash command and interactivity in [manifest.json](../manifest.json). Reinstall the app after updating it, which also grants any scopes added since the last install.

## Syncing the manifest from GitHub

The [Sync Slack app manifest](../.github/workflows/manifest.yml) GitHub Action validates [manifest.json](../manifest.json) with `apps.manifest.validate` and then applies it to one Slack app with `apps.manifest.update`. It runs on pushes to `master` that change `manifest.json`, and by hand from the Actions tab (Run workflow). It is off by default.

To turn it on, in the repository's Settings, Secrets and variables, Actions:

1. Get a service token with the [Slack CLI](https://docs.slack.dev/tools/slack-cli/guides/authorizing-the-slack-cli): run `slack auth token`, paste the `/slackauthticket` command it prints into a message box in the app's workspace, and enter the challenge code. The `xoxp-` token it prints doesn't expire. The token acts as the person who made it, who must be a collaborator on the app.
2. Add it as the secret `SLACK_SERVICE_TOKEN`.
3. Add the variable `SLACK_APP_ID`: the app's ID, `A…`, from its Basic Information page.
4. Add the variable `SLACK_MANIFEST_SYNC_ENABLED` set to `true`.

The job is skipped unless `SLACK_MANIFEST_SYNC_ENABLED` is `true`, and skipped with a notice if the secret is missing. With the secret but no `SLACK_APP_ID`, it fails.

- The update replaces the app's whole configuration with `manifest.json`. Anything set by hand in the app's settings and missing from the file, such as [address commands](#slash-commands-for-xmpp-addresses), is removed.
- A change to the bot's or a user's scopes still needs a workspace admin to approve the app, or to reinstall it, before the new scopes apply. The run warns when the update changed scopes. Other changes, such as a new slash command or event, apply at once.
- The manifest describes one app. Each deployment, such as Termina's slack-relay, has its own Slack app, so it needs its own app ID and token, in its own fork or repository, or should leave the Action off. Never point two deployments at the same app.

## Run

```sh
slack run      # development, with the Slack CLI
pnpm build && pnpm start
pnpm test      # build, lint, tests
nix build      # the package, as naboo runs it
docker build -t slackjaw .   # the image, as slack-relay runs it
```

The image runs as the `node` user and keeps its state in `/var/lib/slackjaw`. Give it the configuration as environment variables, and the component password in `XMPP_COMPONENT_PASSWORD`.
