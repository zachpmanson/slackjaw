import { readXmppAction, slackAction } from './actions.js';
import type { BridgeLogger, Bridges } from './bridges.js';
import { xmppToSlack } from './mentions.js';
import type { MessageIds } from './message-ids.js';
import { type AvatarLinks, avatarUrl } from './occupants.js';
import type { Puppets } from './puppets.js';
import type { RoomMessage } from './relay.js';
import { splitSlackText } from './split-message.js';
import { type SlackThreadLookup, slackThreadFor } from './threads.js';
import { relayXmppFile, type XmppFileRelay } from './xmpp-files.js';
import type { XmppFormat } from './xmpp-format.js';
import type { XmppRooms } from './xmpp-rooms.js';

export type SlackPost = {
  channel: string;
  text: string;
  username: string;
  thread_ts?: string;
  icon_url?: string;
};

export type RelayToSlackDeps = {
  bridges: Pick<Bridges, 'channelFor'>;
  puppets: Pick<Puppets, 'slackUsersIn'>;
  rooms: Pick<XmppRooms, 'occupantAt'>;
  messageIds: Pick<MessageIds, 'record'> & SlackThreadLookup['messageIds'];
  rootInSlack: SlackThreadLookup['rootInSlack'];
  postMessage: (post: SlackPost) => Promise<{ ts?: string }>;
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

export const relayToSlack =
  (deps: RelayToSlackDeps) =>
  async (message: RoomMessage, sentAt?: Date): Promise<void> => {
    const { bridges, puppets, rooms, messageIds, postMessage, avatarLinks, logger } = deps;
    const { room, nick, stanzaId } = message;
    const channel = bridges.channelFor(room);
    if (!channel) {
      return;
    }
    const { threadTs, body, mentions } = await slackThreadFor(message, channel, {
      messageIds,
      rootInSlack: deps.rootInSlack,
    });
    const slackUsers = puppets.slackUsersIn(room);
    const sharedFile = await relayXmppFile(
      { nick, body, oobUrl: message.oobUrl },
      { channel, ...(threadTs ? { threadTs } : {}) },
      {
        ...deps.files,
        logger,
        formatCaption: (caption) => xmppToSlack(caption, [], slackUsers, undefined, deps.xmppFormat),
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
            return messageIds.record({ room, stanzaId, channel, ts, ...(threadTs ? { threadTs } : {}) });
          })
          .catch((error) => logger.warn('Unable to save message IDs', error));
      }
      return;
    }
    const action = readXmppAction({ body, mentions });
    const converted = xmppToSlack(
      action?.body ?? body,
      action?.mentions ?? mentions,
      slackUsers,
      { broadcasts: deps.broadcastsIn(channel), groups: await deps.userGroupHandles() },
      deps.xmppFormat,
    );
    const text = action ? slackAction(converted) : converted;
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
        messageIds
          .record({
            room,
            stanzaId,
            channel,
            ts,
            ...(threadTs ? { threadTs } : {}),
            ...(laterPartsTs.length > 0 ? { laterPartsTs } : {}),
          })
          .catch((error) => logger.warn('Unable to save message IDs', error));
      }
    }
  };
