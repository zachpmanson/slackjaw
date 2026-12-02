import { type ActionText, readXmppAction, slackAction } from './actions.js';
import type { BridgeLogger, Bridges } from './bridges.js';
import { occupantKey } from './edits.js';
import { xmppToSlack } from './mentions.js';
import type { MessageIds, RelayedMessage } from './message-ids.js';
import { type AvatarLinks, avatarUrl } from './occupants.js';
import type { Puppets } from './puppets.js';
import type { RoomMessage } from './relay.js';
import { splitSlackText } from './split-message.js';
import { type SlackThreadLookup, slackThreadFor } from './threads.js';
import { fileCaption, fileComment, fileLinkIn, relayXmppFile, type XmppFileRelay } from './xmpp-files.js';
import type { XmppFormat } from './xmpp-format.js';
import type { XmppRooms } from './xmpp-rooms.js';

export type SlackPost = {
  channel: string;
  text: string;
  username: string;
  thread_ts?: string;
  icon_url?: string;
};

export type SlackUpdate = { channel: string; ts: string; text: string };

export type RelayToSlackDeps = {
  bridges: Pick<Bridges, 'channelFor'>;
  puppets: Pick<Puppets, 'slackUsersIn'>;
  rooms: Pick<XmppRooms, 'occupantAt'>;
  messageIds: Pick<MessageIds, 'record' | 'byXmppId'> & SlackThreadLookup['messageIds'];
  rootInSlack: SlackThreadLookup['rootInSlack'];
  postMessage: (post: SlackPost) => Promise<{ ts?: string }>;
  updateMessage: (update: SlackUpdate) => Promise<unknown>;
  deleteMessage: (channel: string, ts: string) => Promise<unknown>;
  files: Omit<XmppFileRelay, 'logger' | 'formatCaption'>;
  broadcastsIn: (channel: string) => boolean;
  userGroupHandles: () => Promise<ReadonlyMap<string, string>>;
  avatarLinks?: AvatarLinks;
  xmppFormat?: XmppFormat;
  messageLength?: number;
  logger: BridgeLogger;
};

const pad = (value: number) => String(value).padStart(2, '0');

export const sentAtLabel = (sentAt: Date): string => {
  const epoch = Math.floor(sentAt.getTime() / 1000);
  const fallback = `${sentAt.getUTCFullYear()}-${pad(sentAt.getUTCMonth() + 1)}-${pad(sentAt.getUTCDate())} ${pad(sentAt.getUTCHours())}:${pad(sentAt.getUTCMinutes())} UTC`;
  return `[<!date^${epoch}^{date_short_pretty} {time}|${fallback}>]`;
};

const STARTS_A_BLOCK = /^(>|```)/;

export const withSentAt = (text: string, sentAt: Date): string =>
  `${sentAtLabel(sentAt)}${STARTS_A_BLOCK.test(text) ? '\n' : ' '}${text}`;

const slackTextFor = async (deps: RelayToSlackDeps, room: string, channel: string, said: ActionText) => {
  const action = readXmppAction(said);
  const converted = xmppToSlack(
    action?.body ?? said.body,
    action?.mentions ?? said.mentions,
    deps.puppets.slackUsersIn(room),
    { broadcasts: deps.broadcastsIn(channel), groups: await deps.userGroupHandles() },
    deps.xmppFormat,
  );
  return action ? slackAction(converted) : converted;
};

const relayedWith = (original: RelayedMessage, partsTs: string[]): RelayedMessage => {
  const [ts = original.ts, ...laterPartsTs] = partsTs;
  return {
    room: original.room,
    stanzaId: original.stanzaId,
    ...(original.originId ? { originId: original.originId } : {}),
    ...(original.messageId ? { messageId: original.messageId } : {}),
    ...(original.sender ? { sender: original.sender } : {}),
    ...(original.fileId ? { fileId: original.fileId } : {}),
    channel: original.channel,
    ts,
    ...(original.threadTs ? { threadTs: original.threadTs } : {}),
    ...(laterPartsTs.length > 0 ? { laterPartsTs } : {}),
  };
};

const formatCaption = (deps: RelayToSlackDeps, room: string) => (caption: string) =>
  xmppToSlack(caption, [], deps.puppets.slackUsersIn(room), undefined, deps.xmppFormat);

const correctFileInSlack = async (
  deps: RelayToSlackDeps,
  message: RoomMessage,
  original: RelayedMessage,
  body: string,
) => {
  const caption = fileCaption(
    { body, ...(message.oobDesc ? { oobDesc: message.oobDesc } : {}) },
    fileLinkIn({ body, ...(message.oobUrl ? { oobUrl: message.oobUrl } : {}) }, deps.files.urlHosts) ?? message.oobUrl,
  );
  const text = fileComment(message.nick, caption && formatCaption(deps, message.room)(caption));
  await deps.updateMessage({ channel: original.channel, ts: original.ts, text });
};

const correctInSlack = async (deps: RelayToSlackDeps, message: RoomMessage, channel: string, sender: string) => {
  const { room, nick, replaces } = message;
  const original = replaces ? deps.messageIds.byXmppId(room, replaces) : undefined;
  if (!original || original.channel !== channel || original.sender !== sender || (message.oobUrl && !original.fileId)) {
    deps.logger.info(`Skipping a correction from ${nick} in ${room}: it corrects no message they sent here`);
    return;
  }
  const { body, mentions } = await slackThreadFor(message, channel, {
    messageIds: deps.messageIds,
    rootInSlack: deps.rootInSlack,
  });
  if (original.fileId) {
    await correctFileInSlack(deps, message, original, body);
    return;
  }
  const text = await slackTextFor(deps, room, channel, { body, mentions });
  const parts = splitSlackText(text, deps.messageLength);
  const earlierTs = [original.ts, ...(original.laterPartsTs ?? [])];
  const iconUrl = avatarUrl(deps.rooms.occupantAt(room, nick), deps.avatarLinks);
  const partsTs: string[] = [];
  for (const [index, part] of parts.entries()) {
    const ts = earlierTs[index];
    if (ts) {
      await deps.updateMessage({ channel, ts, text: part });
      partsTs.push(ts);
      continue;
    }
    const posted = await deps.postMessage({
      channel,
      text: part,
      username: nick,
      ...(original.threadTs ? { thread_ts: original.threadTs } : {}),
      ...(iconUrl ? { icon_url: iconUrl } : {}),
    });
    if (posted.ts) {
      partsTs.push(posted.ts);
    }
  }
  for (const ts of earlierTs.slice(parts.length)) {
    await deps.deleteMessage(channel, ts);
  }
  if (partsTs.join(' ') !== earlierTs.join(' ')) {
    await deps.messageIds.record(relayedWith(original, partsTs));
  }
};

export const relayToSlack =
  (deps: RelayToSlackDeps) =>
  async (message: RoomMessage, sentAt?: Date): Promise<void> => {
    const { bridges, rooms, messageIds, postMessage, avatarLinks, logger } = deps;
    const { room, nick, stanzaId } = message;
    const channel = bridges.channelFor(room);
    if (!channel) {
      return;
    }
    const sender = occupantKey(nick, message.occupantId, rooms.occupantAt(room, nick)?.jid);
    if (message.replaces) {
      await correctInSlack(deps, message, channel, sender);
      return;
    }
    const { threadTs, body, mentions } = await slackThreadFor(message, channel, {
      messageIds,
      rootInSlack: deps.rootInSlack,
    });
    const record = (relayedId: string, ts: string, laterPartsTs: string[] = [], fileId?: string) =>
      messageIds.record({
        room,
        stanzaId: relayedId,
        ...(message.originId ? { originId: message.originId } : {}),
        ...(message.messageId ? { messageId: message.messageId } : {}),
        sender,
        ...(fileId ? { fileId } : {}),
        channel,
        ts,
        ...(threadTs ? { threadTs } : {}),
        ...(laterPartsTs.length > 0 ? { laterPartsTs } : {}),
      });
    const sharedFile = await relayXmppFile(
      {
        nick,
        body,
        ...(message.oobUrl ? { oobUrl: message.oobUrl } : {}),
        ...(message.oobDesc ? { oobDesc: message.oobDesc } : {}),
      },
      { channel, ...(threadTs ? { threadTs } : {}) },
      {
        ...deps.files,
        logger,
        formatCaption: formatCaption(deps, room),
        ...(sentAt ? { labelComment: (comment: string) => withSentAt(comment, sentAt) } : {}),
      },
    );
    if (sharedFile) {
      if (stanzaId) {
        sharedFile
          .postedTs()
          .then((ts) => {
            if (!ts) {
              logger.warn(`Slack never reported where it posted the file from ${stanzaId}`);
              return;
            }
            return record(stanzaId, ts, [], sharedFile.fileId);
          })
          .catch((error) => logger.warn('Unable to save message IDs', error));
      }
      return;
    }
    const linked =
      message.oobUrl && !body.includes(message.oobUrl)
        ? [body.trim(), message.oobUrl].filter(Boolean).join('\n')
        : body;
    const text = await slackTextFor(deps, room, channel, { body: linked, mentions });
    const iconUrl = avatarUrl(rooms.occupantAt(room, nick), avatarLinks);
    const postedTs: string[] = [];
    try {
      for (const part of splitSlackText(sentAt ? withSentAt(text, sentAt) : text, deps.messageLength)) {
        const { ts } = await postMessage({
          channel,
          text: part,
          username: nick,
          ...(threadTs ? { thread_ts: threadTs } : {}),
          ...(iconUrl ? { icon_url: iconUrl } : {}),
        });
        if (ts) {
          postedTs.push(ts);
        }
      }
    } finally {
      const [ts, ...laterPartsTs] = postedTs;
      if (ts && stanzaId) {
        record(stanzaId, ts, laterPartsTs).catch((error) => logger.warn('Unable to save message IDs', error));
      }
    }
  };
