import { App, LogLevel, SocketModeReceiver } from '@slack/bolt';
import 'dotenv/config';
import { Avatars, fetchImage, puppetProfile } from './bridge/avatars.js';
import { BotAccess } from './bridge/bot-access.js';
import { BotAccounts } from './bridge/bot-accounts.js';
import { MAX_BOT_AVATAR_BYTES } from './bridge/bot-avatars.js';
import { createBotFeed } from './bridge/bot-feed.js';
import { type BotState, loadBotState } from './bridge/bot-store.js';
import { Bridges } from './bridge/bridges.js';
import { CatchUp } from './bridge/catch-up.js';
import { readBridgeConfig } from './bridge/config.js';
import { DirectMessages } from './bridge/direct-messages.js';
import { DirectPartners } from './bridge/direct-partners.js';
import { occupantKey } from './bridge/edits.js';
import { type FileShareMessage, FileShares } from './bridge/file-shares.js';
import { HttpUpload } from './bridge/http-upload.js';
import { JoinPartNotices } from './bridge/join-part.js';
import { createMessageIdWriter, loadMessageIds, MessageIds } from './bridge/message-ids.js';
import { createPositionWriter, loadPositions, Positions } from './bridge/positions.js';
import { createPublicRoomFeed } from './bridge/public-room-feed.js';
import { Puppets, puppetNick } from './bridge/puppets.js';
import { ReactionTally } from './bridge/reactions.js';
import { reconcile } from './bridge/reconcile.js';
import { relayToSlack } from './bridge/relay-to-slack.js';
import { relayRetractionsToSlack } from './bridge/retractions-to-slack.js';
import { slackDirectory } from './bridge/slack-directory.js';
import { downloadSlackFile } from './bridge/slack-files.js';
import { slackHistory } from './bridge/slack-history.js';
import { listSlackPeople, listWorkspaceAdmins, SlackPeople } from './bridge/slack-people.js';
import { createStateWriter, loadState } from './bridge/state-store.js';
import { rootInSlack, ThreadRoots } from './bridge/threads.js';
import { Topics } from './bridge/topics.js';
import { listSlackUserGroups, UserGroups } from './bridge/user-groups.js';
import { createXmppAdminApi } from './bridge/xmpp-admin-api.js';
import { connectXmppRooms } from './bridge/xmpp-rooms.js';
import botCommands from './listeners/commands/bots.js';
import commandListeners from './listeners/commands/index.js';
import directMessageListeners from './listeners/direct-messages/index.js';
import { directRelaysToSlack } from './listeners/direct-messages/relay-to-slack.js';
import registerListeners from './listeners/index.js';
import {
  fetchThreadRoot,
  findOwnIdentity,
  findSender,
  type RelayContext,
  relaySlackMessage,
} from './listeners/messages/relay-to-xmpp.js';
import { relayReactionsToSlack } from './listeners/reactions/relay-to-slack.js';
import { slackTopics, slackTopicToXmpp } from './listeners/topics/index.js';

const config = readBridgeConfig();

const receiver = new SocketModeReceiver({ appToken: process.env.SLACK_APP_TOKEN ?? '', logLevel: LogLevel.INFO });

const app = new App({
  token: process.env.SLACK_BOT_TOKEN,
  receiver,
  logLevel: LogLevel.INFO,
});

const userGroups = new UserGroups(listSlackUserGroups(app.client), app.logger);

(async () => {
  try {
    const state = await loadState(config.stateFile);
    const botState = await loadBotState(config.botsFile);
    const messageIds = new MessageIds(
      await loadMessageIds(config.messageIdsFile),
      createMessageIdWriter(config.messageIdsFile),
    );
    const positions = new Positions(
      await loadPositions(config.positionsFile),
      createPositionWriter(config.positionsFile),
    );
    const own = await findOwnIdentity(app.client);
    const rooms = await connectXmppRooms(
      config.xmpp,
      (message) => catchUp.roomLive(message, () => relayRoom(message)),
      app.logger,
      (room, stanzaId) => catchUp.roomUnrelayed(room, stanzaId),
    );
    const directory = slackDirectory(app.client);
    const feedPath = process.env.SLACKJAW_PUBLIC_ROOM_FEED;
    const feed = feedPath
      ? createPublicRoomFeed(feedPath, directory.listMemberChannels, (id) => verifyPublicRoom(id))
      : undefined;
    const bridges = new Bridges(state, createStateWriter(config.stateFile), rooms, {
      mucService: config.xmpp.mucService,
      roomOwners: config.xmpp.roomOwners,
      logger: app.logger,
      invalidatePublicRooms: feed?.invalidate,
      onBridged: (channelId) => {
        void botAccess.bridged(channelId);
      },
      onMadePrivate: (channelId) => {
        void botAccess.madePrivate(channelId);
      },
    });
    const saveBots = createStateWriter<BotState>(config.botsFile);
    const botFeedPath = process.env.SLACKJAW_BOT_FEED;
    const writeBotFeed = botFeedPath ? createBotFeed(botFeedPath, own.teamId) : undefined;
    const publishBots = async (bots: BotState) => {
      await writeBotFeed?.(bots).catch((error) => app.logger.warn('Unable to write the bot feed', error));
    };
    const botAccess = new BotAccess(botState, {
      rooms,
      bridges,
      save: async (bots) => {
        await saveBots(bots);
        await publishBots(bots);
      },
      notify: async (channel, text) => {
        await app.client.chat.postMessage({
          channel,
          text,
          blocks: [{ type: 'context', elements: [{ type: 'plain_text', text }] }],
        });
      },
      logger: app.logger,
    });
    async function verifyPublicRoom(id: string): Promise<string | undefined> {
      const room = bridges.publicRoomFor(id);
      if (!room || !room.endsWith(`@${config.xmpp.mucService}`)) return;
      try {
        if ((await rooms.isOpenPublicRoom(room)) && bridges.publicRoomFor(id) === room) return room;
      } catch (error) {
        app.logger.warn(`Unable to verify public bridge room ${room}`, error);
      }
    }
    await feed?.invalidate();
    await publishBots(botState);
    const avatars = new Avatars(fetchImage, app.logger);
    const puppets = new Puppets(
      rooms,
      config.xmpp.domain,
      app.logger,
      async (sender) => (await avatars.of(sender))?.hash,
    );
    const people = new SlackPeople(listSlackPeople(app.client), config.xmpp.domain);
    const topics = new Topics({
      bridges,
      rooms,
      slack: slackTopics(app.client),
      toXmpp: slackTopicToXmpp(app.client, puppets, config.xmppFormat),
      logger: app.logger,
    });
    rooms.onSubjectChange((change) => topics.fromXmpp(change));
    if (config.joinPart) {
      const notices = new JoinPartNotices({
        channelFor: (room) => bridges.channelFor(room),
        isBridgeOccupant: (room, nick) => rooms.isBridgeNick(room, nick),
        post: async ({ channel, text }) => {
          await app.client.chat.postMessage({
            channel,
            text,
            blocks: [{ type: 'context', elements: [{ type: 'mrkdwn', text }] }],
          });
        },
        delayMs: config.joinPart.delayMs,
        logger: app.logger,
      });
      rooms.onPresence((presence, context) => notices.observe(presence, context));
      rooms.onReconnect(() => notices.reset());
    }
    const upload = new HttpUpload(rooms.request, config.xmpp.domain, config.files.upload);
    const fileShares = new FileShares();
    receiver.client.on('message', ({ event }: { event?: FileShareMessage }) => {
      if (event) {
        fileShares.observe(event);
      }
    });
    const xmppFileUploads = {
      files: app.client.files,
      urlHosts: config.files.urlHosts,
      maxBytes: config.files.maxBytes,
      shares: fileShares,
      unlistedHosts: new Set<string>(),
    };
    const deleteFile = (file: string) => app.client.files.delete({ file });
    const openDm = async (userId: string) => {
      const { channel } = await app.client.conversations.open({ users: userId });
      if (!channel?.id) {
        throw new Error(`Slack opened no direct message with ${userId}`);
      }
      return channel.id;
    };
    const directMessages = new DirectMessages({
      domain: config.xmpp.domain,
      allowedDomains: config.directMessages.allowedDomains,
      people,
      partners: await DirectPartners.load(config.directMessages.stateFile, app.logger),
      slack: {
        openDm,
        threadRoot: (channel, ts) => fetchThreadRoot(app.client, puppetNick, channel, ts, config.xmppFormat),
      },
      toSlack: directRelaysToSlack({
        client: app.client,
        people,
        messageIds,
        rootInSlack: rootInSlack(app.client),
        postMessage: (post) => app.client.chat.postMessage(post),
        updateMessage: (update) => app.client.chat.update(update),
        deleteMessage: (channel, ts) => app.client.chat.delete({ channel, ts }),
        deleteFile,
        files: xmppFileUploads,
        xmppFormat: config.xmppFormat,
        messageLength: config.messageLength,
        logger: app.logger,
      }),
      xmpp: { send: (stanza) => rooms.sendStanza(stanza) },
      messageIds,
      fileSharing: {
        maxBytes: config.files.maxBytes,
        download: downloadSlackFile(process.env.SLACK_BOT_TOKEN ?? '', config.files.maxBytes),
        upload: (from, file) => upload.upload(from, file),
      },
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
    rooms.onRetractions(
      relayRetractionsToSlack({
        bridges,
        messageIds,
        senderOf: (room, nick, occupantId) => occupantKey(nick, occupantId, rooms.occupantAt(room, nick)?.jid),
        deleteMessage: (channel, ts) => app.client.chat.delete({ channel, ts }),
        deleteFile,
        logger: app.logger,
      }),
    );
    const relayContext: RelayContext = {
      bridges,
      puppets,
      messageIds,
      own,
      mentions: {
        peopleIn: (room) => rooms.peopleIn(room),
        peopleByNickIn: (room) => rooms.peopleByNickIn(room),
        userGroups,
        dates: { timeZone: config.mentions.timeZone, now: () => new Date() },
        format: config.xmppFormat,
      },
      files: {
        maxBytes: config.files.maxBytes,
        upload: (from, file) => upload.upload(from, file),
      },
      componentDomain: config.xmpp.domain,
      roots: new ThreadRoots(),
    };
    const relayRoom = relayToSlack({
      bridges,
      puppets,
      rooms,
      messageIds,
      rootInSlack: rootInSlack(app.client),
      postMessage: (post) => app.client.chat.postMessage(post),
      updateMessage: (update) => app.client.chat.update(update),
      deleteMessage: (channel, ts) => app.client.chat.delete({ channel, ts }),
      files: xmppFileUploads,
      broadcastsIn: (channel) => !config.mentions.plainBroadcastChannels.has(channel),
      userGroupHandles: () => userGroups.handles(),
      avatarLinks: config.avatarLinks,
      xmppFormat: config.xmppFormat,
      messageLength: config.messageLength,
      logger: app.logger,
    });
    const catchUp = new CatchUp({
      bridges,
      positions,
      messageIds,
      own,
      slack: slackHistory(app.client),
      archive: rooms.queryArchive,
      relaySlack: relaySlackMessage(relayContext, app.client, app.logger),
      relayRoom,
      limits: config.catchUp,
      logger: app.logger,
    });
    rooms.onReconnect((rejoined) => catchUp.reconnected('room', rejoined));
    receiver.client.on('connected', () => catchUp.reconnected('slack'));
    if (config.legacyBridge) {
      await bridges.adoptLegacy(config.legacyBridge);
    }
    const joined = bridges.joinActiveRooms();
    catchUp.reconnected(
      'room',
      joined.catch(() => undefined),
    );
    await joined;
    botAccess
      .seed(config.roomMembers)
      .then(() => botAccess.sync())
      .catch((error) => app.logger.error('Unable to give bots access to the bridged rooms', error));

    registerListeners(app, { ...relayContext, bridges, order: catchUp, topics });
    directMessageListeners.register(app, {
      directMessages,
      people,
      componentDomain: config.xmpp.domain,
      allowedDomains: config.directMessages.allowedDomains,
      own,
      dates: { timeZone: config.mentions.timeZone, now: () => new Date() },
      xmppFormat: config.xmppFormat,
    });
    commandListeners.register(app, config.addressCommands, {
      relay: relayContext,
      directMessages,
      openDm,
      allowedDomains: config.directMessages.allowedDomains,
      dates: { timeZone: config.mentions.timeZone, now: () => new Date() },
    });
    botCommands.register(app, {
      config: config.bots,
      access: botAccess,
      accounts: config.bots
        ? new BotAccounts({
            api: createXmppAdminApi(config.bots.api),
            access: botAccess,
            domain: config.bots.domain,
            downloadAvatar: downloadSlackFile(process.env.SLACK_BOT_TOKEN ?? '', MAX_BOT_AVATAR_BYTES),
            logger: app.logger,
          })
        : undefined,
      bridges,
      lookupUser: async (userId) => {
        const { user } = await app.client.users.info({ user: userId });
        return user && { isAdmin: user.is_admin, isOwner: user.is_owner };
      },
      listWorkspaceAdmins: listWorkspaceAdmins(app.client),
      tellUser: async (userId, text) => {
        await app.client.chat.postMessage({ channel: await openDm(userId), text });
      },
    });
    await app.start();
    try {
      await reconcile(bridges, directory, app.logger, (channel) =>
        topics.reconcile(channel.id, { topic: channel.topic, purpose: channel.purpose }),
      );
    } catch (error) {
      app.logger.error('Unable to catch up with Slack channels; existing bridges keep running', error);
    }
    if (feed) {
      const refreshPublicRooms = () => {
        void feed.refresh().catch((error) => app.logger.warn('Unable to refresh the public-room feed', error));
      };
      refreshPublicRooms();
      setInterval(refreshPublicRooms, 30_000).unref();
    }
    app.logger.info(`Bridging ${bridges.activeChannels().length} Slack channels to XMPP`);
  } catch (error) {
    app.logger.error('Unable to start bridge', error);
    process.exit(1);
  }
})();
