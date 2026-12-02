import { randomUUID } from 'node:crypto';
import type { AllMiddlewareArgs, SlackEventMiddlewareArgs } from '@slack/bolt';
import type { Element } from '@xmpp/xml';
import { asXmppAction, SLACK_ACTION_SUBTYPE } from '../../bridge/actions.js';
import { slackAvatarUrl } from '../../bridge/avatars.js';
import type { BridgeLogger, Bridges } from '../../bridge/bridges.js';
import type { CatchUp } from '../../bridge/catch-up.js';
import type { UploadedFile } from '../../bridge/http-upload.js';
import { delay } from '../../bridge/mam-stanzas.js';
import { type MentionedGroup, type MentionedUser, slackMentionIds, slackToXmpp } from '../../bridge/mentions.js';
import type { MessageIds } from '../../bridge/message-ids.js';
import { slackMessageText } from '../../bridge/message-text.js';
import type { Puppets, SlackSender } from '../../bridge/puppets.js';
import {
  type BotIcons,
  type OwnSlackIdentity,
  type SlackMessage,
  shouldRelaySlackMessage,
} from '../../bridge/relay.js';
import type { DateSettings } from '../../bridge/slack-dates.js';
import { downloadSlackFile, type SlackFile, shareSlackFiles } from '../../bridge/slack-files.js';
import {
  rootOfReply,
  type ThreadedText,
  type ThreadRoot,
  ThreadRoots,
  threadElement,
  threadOf,
  withReply,
} from '../../bridge/threads.js';
import { markTypedNicks } from '../../bridge/typed-nicks.js';
import type { UserGroups } from '../../bridge/user-groups.js';
import type { XmppFormat } from '../../bridge/xmpp-format.js';

type SlackClient = AllMiddlewareArgs['client'];

export type MentionContext = {
  peopleIn: (room: string) => string[];
  peopleByNickIn?: (room: string) => ReadonlyMap<string, string>;
  userGroups: UserGroups;
  dates: DateSettings;
  format?: XmppFormat;
};

export type FileBridging = {
  maxBytes: number;
  upload: (from: string, file: UploadedFile) => Promise<string>;
};

export type RelayContext = {
  bridges: Pick<Bridges, 'roomFor'>;
  puppets: Puppets;
  messageIds: Pick<MessageIds, 'record' | 'bySlack'>;
  own: OwnSlackIdentity;
  mentions: MentionContext;
  files: FileBridging;
  componentDomain: string;
  roots?: ThreadRoots;
  order?: LiveOrder;
};

export type LiveOrder = Pick<CatchUp, 'slackLive'>;

const unordered: LiveOrder = { slackLive: (_message, relay) => relay() };

type BotInfo = { name?: string; appId?: string; avatarUrl?: string };

const senders = new Map<string, SlackSender>();
const bots = new Map<string, BotInfo>();
const channelNames = new Map<string, string>();
const NO_NAMES = { users: new Map(), channels: new Map() };

export const findSender = async (client: SlackClient, userId: string): Promise<SlackSender> => {
  const known = senders.get(userId);
  if (known) {
    return known;
  }
  const { user } = await client.users.info({ user: userId });
  const sender = {
    userId,
    username: user?.name,
    displayName: user?.profile?.display_name || user?.real_name,
    avatarUrl: slackAvatarUrl(user?.profile),
  };
  senders.set(userId, sender);
  return sender;
};

const botIconUrl = (icons?: BotIcons): string | undefined =>
  icons?.image_72 || icons?.image_48 || icons?.icon_url || icons?.image_36 || undefined;

const findBot = async (client: SlackClient, botId: string): Promise<BotInfo> => {
  const known = bots.get(botId);
  if (known) {
    return known;
  }
  const { bot } = await client.bots.info({ bot: botId });
  const info = { name: bot?.name, appId: bot?.app_id, avatarUrl: botIconUrl(bot?.icons) };
  bots.set(botId, info);
  return info;
};

export const findBotSender = async (client: SlackClient, message: SlackMessage): Promise<SlackSender> => {
  const botId = message.bot_id as string;
  let name = message.username?.trim() || message.bot_profile?.name;
  let avatarUrl = botIconUrl(message.icons) ?? botIconUrl(message.bot_profile?.icons);
  if (!name || !avatarUrl) {
    const info = await settled(findBot(client, botId));
    name ||= info?.name;
    avatarUrl ||= info?.avatarUrl;
  }
  return { userId: botId, botId, displayName: name, avatarUrl };
};

export const findOwnIdentity = async (client: SlackClient): Promise<OwnSlackIdentity> => {
  const { user_id: userId, bot_id: botId, team_id: teamId } = await client.auth.test();
  if (!userId) {
    throw new Error('Slack auth.test returned no bot user');
  }
  const appId = botId ? (await settled(findBot(client, botId)))?.appId : undefined;
  return { userId, botId, appId, teamId };
};

export const findChannelName = async (client: SlackClient, channelId: string): Promise<string | undefined> => {
  const known = channelNames.get(channelId);
  if (known) {
    return known;
  }
  const { channel } = await client.conversations.info({ channel: channelId });
  if (channel?.name) {
    channelNames.set(channelId, channel.name);
  }
  return channel?.name;
};

export const settled = async <T>(lookup: Promise<T>): Promise<T | undefined> => {
  try {
    return await lookup;
  } catch {
    return undefined;
  }
};

type SlackRootMessage = {
  user?: string;
  bot_id?: string;
  username?: string;
  bot_profile?: { name?: string };
  text?: string;
};

export const fetchThreadRoot = async (
  client: SlackClient,
  nickOf: (sender: SlackSender) => string,
  channel: string,
  ts: string,
  format: XmppFormat | undefined,
): Promise<ThreadRoot | undefined> => {
  const { messages } = await client.conversations.replies({ channel, ts, limit: 1, inclusive: true });
  const root: SlackRootMessage | undefined = messages?.[0];
  if (!root?.text) {
    return undefined;
  }
  const nick =
    root.user && !root.bot_id ? nickOf(await findSender(client, root.user)) : (root.username ?? root.bot_profile?.name);
  return nick ? { nick, text: slackToXmpp(root.text, { ...NO_NAMES, format }).body } : undefined;
};

const threaded = async (
  text: Omit<ThreadedText, 'extra'>,
  slackMessage: SlackMessage,
  room: string,
  context: {
    client: SlackClient;
    puppets: Puppets;
    messageIds: Pick<MessageIds, 'bySlack'>;
    roots: ThreadRoots;
    format?: XmppFormat;
  },
): Promise<ThreadedText> => {
  const thread = threadOf(slackMessage);
  const withThread = { ...text, extra: thread ? [threadElement(thread)] : [] };
  const rootTs = rootOfReply(slackMessage);
  const rootIds = rootTs ? context.messageIds.bySlack(slackMessage.channel, rootTs) : undefined;
  if (!rootTs || !rootIds || rootIds.room !== room) {
    return withThread;
  }
  const root = await settled(
    context.roots.find(slackMessage.channel, rootTs, () =>
      fetchThreadRoot(
        context.client,
        (sender) => context.puppets.nickIn(room, sender),
        slackMessage.channel,
        rootTs,
        context.format,
      ),
    ),
  );
  return root ? withReply(withThread, { to: `${room}/${root.nick}`, id: rootIds.stanzaId, root }) : withThread;
};

export const forgetSender = (userId: string) => {
  senders.delete(userId);
};

export const forgetChannelName = (channelId: string) => {
  channelNames.delete(channelId);
};

export const withFileInfo = async (client: SlackClient, file: SlackFile): Promise<SlackFile> => {
  if (file.file_access !== 'check_file_info') {
    return file;
  }
  const info = await settled(client.files.info({ file: file.id }));
  return (info?.file as SlackFile | undefined) ?? file;
};

export type XmppText = { plain: string; threaded: ThreadedText };

export const xmppTextFor = async (
  client: SlackClient,
  room: string,
  text: string,
  slackMessage: SlackMessage,
  { puppets, messageIds, mentions: mentionContext }: Pick<RelayContext, 'puppets' | 'messageIds' | 'mentions'>,
  roots: ThreadRoots,
): Promise<XmppText> => {
  const occupants = mentionContext.peopleByNickIn?.(room) ?? new Map<string, string>();
  const marked = markTypedNicks(text, occupants.keys());
  const ids = slackMentionIds(marked);
  const users = new Map<string, MentionedUser>();
  for (const userId of ids.users) {
    const mentioned = await settled(findSender(client, userId));
    if (mentioned) {
      users.set(userId, { nick: puppets.nickIn(room, mentioned), jid: puppets.jidFor(mentioned).split('/')[0] });
    }
  }
  const channels = new Map<string, string>();
  for (const channelId of ids.channels) {
    const name = await settled(findChannelName(client, channelId));
    if (name) {
      channels.set(channelId, name);
    }
  }
  const groups = new Map<string, MentionedGroup>();
  if (ids.groups.length > 0) {
    const known = await mentionContext.userGroups.byId();
    for (const groupId of ids.groups) {
      const group = known.get(groupId);
      if (group) {
        groups.set(groupId, { handle: group.handle, jids: puppets.addressesOfSlackUsersIn(room, group.users) });
      }
    }
  }
  const everyone = ids.broadcast ? mentionContext.peopleIn(room) : [];
  const converted = slackToXmpp(marked, {
    users,
    channels,
    everyone,
    groups,
    occupants,
    dates: mentionContext.dates,
    format: mentionContext.format,
  });
  return {
    plain: converted.body,
    threaded: await threaded(
      slackMessage.subtype === SLACK_ACTION_SUBTYPE ? asXmppAction(converted) : converted,
      slackMessage,
      room,
      {
        client,
        puppets,
        messageIds,
        roots,
        format: mentionContext.format,
      },
    ),
  };
};

export const rememberRoot = (
  roots: ThreadRoots,
  puppets: Puppets,
  room: string,
  sender: SlackSender,
  slackMessage: SlackMessage,
  plain: string,
) => {
  if (!rootOfReply(slackMessage) && slackMessage.ts) {
    roots.remember(slackMessage.channel, slackMessage.ts, { nick: puppets.nickIn(room, sender), text: plain });
  }
};

const relayText = async (
  client: SlackClient,
  room: string,
  sender: SlackSender,
  text: string,
  slackMessage: SlackMessage,
  context: RelayContext,
  roots: ThreadRoots,
  delayed: Element[],
  originId: string,
): Promise<{ stanzaId?: string; plain: string }> => {
  const { plain, threaded: converted } = await xmppTextFor(client, room, text, slackMessage, context, roots);
  const { body, mentions, extra } = converted;
  const stanzaId = await context.puppets.speak(room, sender, body, mentions, [...extra, ...delayed], originId);
  rememberRoot(roots, context.puppets, room, sender, slackMessage, plain);
  return { ...(stanzaId ? { stanzaId } : {}), plain };
};

export const relaySlackMessage = (
  relayContext: RelayContext,
  client: SlackClient,
  logger: BridgeLogger,
  token: string | undefined = client.token,
) => {
  const roots = relayContext.roots ?? new ThreadRoots();
  return async (slackMessage: SlackMessage, sentAt?: Date): Promise<void> => {
    const { bridges, puppets, messageIds, own, files: fileBridging, componentDomain } = relayContext;
    const room = bridges.roomFor(slackMessage.channel);
    if (!room || !shouldRelaySlackMessage(slackMessage, own)) {
      return;
    }
    const text = slackMessageText(slackMessage);
    const sharedFiles = slackMessage.files ?? [];
    if (!text && sharedFiles.length === 0) {
      return;
    }
    const sender = slackMessage.bot_id
      ? await findBotSender(client, slackMessage)
      : await findSender(client, slackMessage.user as string);
    const thread = threadOf(slackMessage);
    const delayed = sentAt ? [delay(sentAt, componentDomain)] : [];
    const originId = randomUUID();
    const relayedText = text
      ? await relayText(client, room, sender, text, slackMessage, relayContext, roots, delayed, originId)
      : undefined;
    const textStanzaId = relayedText?.stanzaId;
    const files = await Promise.all(sharedFiles.map((file) => withFileInfo(client, file)));
    const fileStanzaId =
      files.length > 0
        ? await shareSlackFiles(
            room,
            sender,
            files,
            puppets,
            {
              maxBytes: fileBridging.maxBytes,
              download: downloadSlackFile(token ?? '', fileBridging.maxBytes),
              upload: fileBridging.upload,
            },
            logger,
            [...(thread ? [threadElement(thread)] : []), ...delayed],
            relayedText?.plain,
          )
        : undefined;
    const stanzaId = textStanzaId ?? fileStanzaId;
    const threadTs = rootOfReply(slackMessage);
    if (stanzaId && slackMessage.ts) {
      messageIds
        .record({
          room,
          stanzaId,
          ...(textStanzaId ? { originId } : {}),
          channel: slackMessage.channel,
          ts: slackMessage.ts,
          ...(threadTs ? { threadTs } : {}),
        })
        .catch((error) => logger.warn('Unable to save message IDs', error));
    }
  };
};

export const relayToXmpp = (relayContext: RelayContext) => {
  const order = relayContext.order ?? unordered;
  const context = { ...relayContext, roots: relayContext.roots ?? new ThreadRoots() };
  return async ({
    message,
    client,
    context: bolt,
    logger,
  }: AllMiddlewareArgs & SlackEventMiddlewareArgs<'message'>) => {
    const slackMessage = message as SlackMessage;
    try {
      await order.slackLive(slackMessage, () =>
        relaySlackMessage(context, client, logger, bolt.botToken ?? client.token)(slackMessage),
      );
    } catch (error) {
      logger.error(error);
    }
  };
};
