import { App, LogLevel } from '@slack/bolt';
import 'dotenv/config';
import { Avatars, fetchImage, puppetProfile } from './bridge/avatars.js';
import { Bridges } from './bridge/bridges.js';
import { readBridgeConfig } from './bridge/config.js';
import { xmppToSlack } from './bridge/mentions.js';
import { createMessageIdWriter, loadMessageIds, MessageIds } from './bridge/message-ids.js';
import { avatarUrl } from './bridge/occupants.js';
import { Puppets } from './bridge/puppets.js';
import { reconcile } from './bridge/reconcile.js';
import { slackDirectory } from './bridge/slack-directory.js';
import { createStateWriter, loadState } from './bridge/state-store.js';
import { listSlackUserGroups, UserGroups } from './bridge/user-groups.js';
import { connectXmppRooms } from './bridge/xmpp-rooms.js';
import registerListeners from './listeners/index.js';
import { findOwnIdentity, findSender } from './listeners/messages/relay-to-xmpp.js';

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
      async ({ room, nick, body, mentions, stanzaId }) => {
        const channel = bridges.channelFor(room);
        if (!channel) {
          return;
        }
        const text = xmppToSlack(body, mentions, puppets.slackUsersIn(room), {
          broadcasts: !config.mentions.plainBroadcastChannels.has(channel),
          groups: await userGroups.handles(),
        });
        const iconUrl = avatarUrl(rooms.occupantAt(room, nick), config.avatarLinks);
        const { ts } = await app.client.chat.postMessage({
          channel,
          text,
          username: nick,
          ...(iconUrl ? { icon_url: iconUrl } : {}),
        });
        if (ts && stanzaId) {
          messageIds
            .record({ room, stanzaId, channel, ts })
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
    rooms.answerVcards((jid) =>
      puppetProfile(jid, {
        slackUserFor: (puppet) => puppets.slackUserFor(puppet),
        slackBotFor: (puppet) => puppets.slackBotFor(puppet),
        findSender: (userId) => findSender(app.client, userId),
        avatars,
      }),
    );
    if (config.legacyBridge) {
      await bridges.adoptLegacy(config.legacyBridge);
    }
    await bridges.joinActiveRooms();

    const own = await findOwnIdentity(app.client);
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
