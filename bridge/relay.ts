import type { Element } from '@xmpp/xml';

export type SlackMessage = {
  channel: string;
  subtype?: string;
  bot_id?: string;
  user?: string;
  text?: string;
};

export type RoomMessage = {
  nick: string;
  body: string;
};

const RELAYED_SLACK_SUBTYPES = new Set([undefined, 'thread_broadcast']);

export const shouldRelaySlackMessage = (message: SlackMessage, channel: string): boolean => {
  if (message.channel !== channel) {
    return false;
  }
  if (message.bot_id) {
    return false;
  }
  if (!RELAYED_SLACK_SUBTYPES.has(message.subtype)) {
    return false;
  }
  return !!message.user && !!message.text;
};

export const decodeSlackEntities = (text: string): string =>
  text.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');

export const escapeForSlack = (text: string): string =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

export const formatForXmpp = (senderName: string, text: string): string =>
  `<${senderName}> ${decodeSlackEntities(text)}`;

export const readRoomMessage = (stanza: Element, room: string, ownNick: string): RoomMessage | null => {
  if (!stanza.is('message') || stanza.attrs.type !== 'groupchat') {
    return null;
  }
  const from = String(stanza.attrs.from ?? '');
  const slash = from.indexOf('/');
  if (slash === -1) {
    return null;
  }
  const fromRoom = from.slice(0, slash).toLowerCase();
  const nick = from.slice(slash + 1);
  if (fromRoom !== room || nick === ownNick) {
    return null;
  }
  if (stanza.getChild('delay', 'urn:xmpp:delay')) {
    return null;
  }
  const body = stanza.getChildText('body');
  if (!body) {
    return null;
  }
  return { nick, body };
};
