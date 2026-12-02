import type { Element } from '@xmpp/xml';
import { SLACK_ACTION_SUBTYPE } from './actions.js';
import { isRetraction, readCorrectedId, readMessageId, readOccupantId } from './edits.js';
import { readOobDesc, readOobUrl } from './file-stanzas.js';
import type { XmppMention } from './mentions.js';
import type { SlackMessageContent } from './message-text.js';
import type { SlackFile } from './slack-files.js';
import { readOriginId, readStanzaId } from './stanza-ids.js';
import { type RoomReply, readReply, readThread } from './threads.js';

export type BotIcons = {
  image_72?: string;
  image_48?: string;
  image_36?: string;
  icon_url?: string;
};

export type SlackMessage = SlackMessageContent & {
  channel: string;
  ts?: string;
  thread_ts?: string;
  subtype?: string;
  bot_id?: string;
  app_id?: string;
  user?: string;
  username?: string;
  icons?: BotIcons;
  bot_profile?: { name?: string; app_id?: string; icons?: BotIcons };
  files?: SlackFile[];
};

export type OwnSlackIdentity = {
  userId: string;
  botId?: string;
  appId?: string;
  teamId?: string;
};

export type RoomMessage = {
  room: string;
  nick: string;
  body: string;
  mentions: XmppMention[];
  stanzaId?: string;
  originId?: string;
  messageId?: string;
  occupantId?: string;
  replaces?: string;
  oobUrl?: string;
  oobDesc?: string;
  thread?: string;
  reply?: RoomReply;
};

const RELAYED_SLACK_SUBTYPES = new Set([
  undefined,
  'thread_broadcast',
  'bot_message',
  'file_share',
  SLACK_ACTION_SUBTYPE,
]);

export const isOwnSlackMessage = (message: SlackMessage, own: OwnSlackIdentity): boolean =>
  message.user === own.userId ||
  (!!own.botId && message.bot_id === own.botId) ||
  (!!own.appId && (message.app_id ?? message.bot_profile?.app_id) === own.appId);

export const shouldRelaySlackMessage = (message: SlackMessage, own: OwnSlackIdentity): boolean => {
  if (isOwnSlackMessage(message, own)) {
    return false;
  }
  if (!RELAYED_SLACK_SUBTYPES.has(message.subtype)) {
    return false;
  }
  if (!message.user && !message.bot_id) {
    return false;
  }
  return !!message.text || !!message.blocks?.length || !!message.attachments?.length || !!message.files?.length;
};

export const decodeSlackEntities = (text: string): string =>
  text.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');

export const escapeForSlack = (text: string): string =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

export const readMentions = (stanza: Element): XmppMention[] =>
  stanza
    .getChildren('reference', 'urn:xmpp:reference:0')
    .filter((reference) => reference.attrs.type === 'mention' && String(reference.attrs.uri ?? '').startsWith('xmpp:'))
    .map((reference) => ({
      begin: Number(reference.attrs.begin),
      end: Number(reference.attrs.end),
      jid: String(reference.attrs.uri).slice('xmpp:'.length).split('?')[0],
    }))
    .filter(({ begin, end }) => Number.isInteger(begin) && Number.isInteger(end) && begin >= 0 && begin < end);

export const readRoomMessage = (
  stanza: Element,
  ownNicks: ReadonlyMap<string, ReadonlySet<string>>,
): RoomMessage | null => {
  if (!stanza.is('message') || stanza.attrs.type !== 'groupchat') {
    return null;
  }
  const from = String(stanza.attrs.from ?? '');
  const slash = from.indexOf('/');
  if (slash === -1) {
    return null;
  }
  const room = from.slice(0, slash).toLowerCase();
  const nick = from.slice(slash + 1);
  const roomNicks = ownNicks.get(room);
  if (!roomNicks || roomNicks.has(nick)) {
    return null;
  }
  if (stanza.getChild('delay', 'urn:xmpp:delay') || isRetraction(stanza)) {
    return null;
  }
  const body = stanza.getChildText('body');
  if (!body) {
    return null;
  }
  const stanzaId = readStanzaId(stanza, room);
  const originId = readOriginId(stanza);
  const messageId = readMessageId(stanza);
  const occupantId = readOccupantId(stanza);
  const replaces = readCorrectedId(stanza);
  const oobUrl = readOobUrl(stanza);
  const oobDesc = oobUrl ? readOobDesc(stanza) : undefined;
  const thread = readThread(stanza);
  const reply = readReply(stanza, body);
  return {
    room,
    nick,
    body,
    mentions: readMentions(stanza),
    ...(stanzaId ? { stanzaId } : {}),
    ...(originId ? { originId } : {}),
    ...(messageId && messageId !== originId ? { messageId } : {}),
    ...(occupantId ? { occupantId } : {}),
    ...(replaces ? { replaces } : {}),
    ...(oobUrl ? { oobUrl } : {}),
    ...(oobDesc ? { oobDesc } : {}),
    ...(thread ? { thread } : {}),
    ...(reply ? { reply } : {}),
  };
};
