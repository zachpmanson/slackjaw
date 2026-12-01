import { App, LogLevel } from '@slack/bolt';
import 'dotenv/config';
import { Avatars, fetchImage, puppetProfile } from './bridge/avatars.js';
import { Bridges } from './bridge/bridges.js';
import { readBridgeConfig } from './bridge/config.js';
import { DirectMessages } from './bridge/direct-messages.js';
import { DirectPartners } from './bridge/direct-partners.js';
import { HttpUpload } from './bridge/http-upload.js';
import { xmppToSlack } from './bridge/mentions.js';
import { createMessageIdWriter, loadMessageIds, MessageIds } from './bridge/message-ids.js';
import { avatarUrl } from './bridge/occupants.js';
import { Puppets } from './bridge/puppets.js';
import { ReactionTally } from './bridge/reactions.js';
import { reconcile } from './bridge/reconcile.js';
import { slackDirectory } from './bridge/slack-directory.js';
import { listSlackPeople, SlackPeople } from './bridge/slack-people.js';
import { createStateWriter, loadState } from './bridge/state-store.js';
import { rootInSlack, slackThreadFor } from './bridge/threads.js';
import { listSlackUserGroups, UserGroups } from './bridge/user-groups.js';
import { relayXmppFile } from './bridge/xmpp-files.js';
import { connectXmppRooms } from './bridge/xmpp-rooms.js';
import directMessageListeners from './listeners/direct-messages/index.js';
import registerListeners from './listeners/index.js';
import { findOwnIdentity, findSender } from './listeners/messages/relay-to-xmpp.js';
import { relayReactionsToSlack } from './listeners/reactions/relay-to-slack.js';

const config = readBridgeConfig();

const app = new App({
  token: process.env.SLACK_BOT_TOKEN,
  socketMode: true,
  appToken: process.env.SLACK_APP_TOKEN,
  logLevel: LogLevel.INFO,
});

const userGroups = new UserGroups(listSlackUserGroups(app.client), app.logger);

(async () => {
  try {
    const state = await loadState(config.stateFile);
    const messageIds = new MessageIds(
      await loadMessageIds(config.messageIdsFile),
      createMessageIdWriter(config.messageIdsFile),
    );
    const rooms = await connectXmppRooms(
      config.xmpp,
      async (message) => {
        const { room, nick, stanzaId } = message;
        const channel = bridges.channelFor(room);
        if (!channel) {
          return;
        }
        const { threadTs, body, mentions } = await slackThreadFor(message, channel, {
          messageIds,
          rootInSlack: rootInSlack(app.client),
        });
        const slackUsers = puppets.slackUsersIn(room);
        const sharedFile = await relayXmppFile(
          { nick, body, oobUrl: message.oobUrl },
          { channel, ...(threadTs ? { threadTs } : {}) },
          {
            files: app.client.files,
            urlHosts: config.files.urlHosts,
            maxBytes: config.files.maxBytes,
            logger: app.logger,
            formatCaption: (caption) => xmppToSlack(caption, [], slackUsers),
          },
        );
        if (sharedFile) {
          return;
        }
        const text = xmppToSlack(body, mentions, slackUsers, {
          broadcasts: !config.mentions.plainBroadcastChannels.has(channel),
          groups: await userGroups.handles(),
        });
        const iconUrl = avatarUrl(rooms.occupantAt(room, nick), config.avatarLinks);
        const { ts } = await app.client.chat.postMessage({
          channel,
          text,
          username: nick,
          ...(threadTs ? { thread_ts: threadTs } : {}),
          ...(iconUrl ? { icon_url: iconUrl } : {}),
        });
        if (ts && stanzaId) {
          messageIds
            .record({ room, stanzaId, channel, ts, ...(threadTs ? { threadTs } : {}) })
            .catch((error) => app.logger.warn('Unable to save message IDs', error));
        }
      },
      app.logger,
    );
    const bridges = new Bridges(state, createStateWriter(config.stateFile), rooms, {
      mucService: config.xmpp.mucService,
      roomOwners: config.xmpp.roomOwners,
      logger: app.logger,
    });
    const avatars = new Avatars(fetchImage, app.logger);
    const puppets = new Puppets(
      rooms,
      config.xmpp.domain,
      app.logger,
      async (sender) => (await avatars.of(sender))?.hash,
    );
    const people = new SlackPeople(listSlackPeople(app.client), config.xmpp.domain);
    const directMessages = new DirectMessages({
      domain: config.xmpp.domain,
      allowedDomains: config.directMessages.allowedDomains,
      people,
      partners: await DirectPartners.load(config.directMessages.stateFile, app.logger),
      slack: {
        openDm: async (userId) => {
          const { channel } = await app.client.conversations.open({ users: userId });
          if (!channel?.id) {
            throw new Error(`Slack opened no direct message with ${userId}`);
          }
          return channel.id;
        },
        post: async (channel, text, username) => {
          await app.client.chat.postMessage({ channel, text, username });
        },
      },
      xmpp: { send: (stanza) => rooms.sendStanza(stanza) },
      logger: app.logger,
    });
    rooms.answerDirectMessages((stanza) => directMessages.fromXmpp(stanza));
    rooms.answerVcards((jid) =>
      puppetProfile(jid, {
        slackUserFor: (puppet) => puppets.slackUserFor(puppet) ?? people.userFor(puppet),
        slackBotFor: (puppet) => puppets.slackBotFor(puppet),
        findSender: (userId) => findSender(app.client, userId),
        avatars,
      }),
    );
    rooms.onReactions(
      relayReactionsToSlack({
        client: app.client,
        bridges,
        messageIds,
        tally: new ReactionTally(),
        senderOf: (room, nick) => rooms.occupantAt(room, nick)?.jid ?? nick,
        logger: app.logger,
      }),
    );
    if (config.legacyBridge) {
      await bridges.adoptLegacy(config.legacyBridge);
    }
    await bridges.joinActiveRooms();

    const own = await findOwnIdentity(app.client);
    const upload = new HttpUpload(rooms.request, config.xmpp.domain, config.files.upload);
    registerListeners(app, {
      bridges,
      puppets,
      messageIds,
      own,
      mentions: {
        peopleIn: (room) => rooms.peopleIn(room),
        userGroups,
        dates: { timeZone: config.mentions.timeZone, now: () => new Date() },
      },
      files: {
        maxBytes: config.files.maxBytes,
        upload: (from, file) => upload.upload(from, file),
      },
    });
    directMessageListeners.register(app, {
      directMessages,
      people,
      componentDomain: config.xmpp.domain,
      allowedDomains: config.directMessages.allowedDomains,
      own,
      dates: { timeZone: config.mentions.timeZone, now: () => new Date() },
    });
    await app.start();
    try {
      await reconcile(bridges, slackDirectory(app.client), app.logger);
    } catch (error) {
      app.logger.error('Unable to catch up with Slack channels; existing bridges keep running', error);
    }
    app.logger.info(`Bridging ${bridges.activeChannels().length} Slack channels to XMPP`);
  } catch (error) {
    app.logger.error('Unable to start bridge', error);
    process.exit(1);
  }
})();
