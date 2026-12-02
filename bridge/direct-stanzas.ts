import { xml } from '@xmpp/component';
import type { Element } from '@xmpp/xml';
import { RETRACTIONS, readCorrectedId } from './edits.js';
import { oobLink, readOobDesc, readOobUrl } from './file-stanzas.js';
import type { XmppMention } from './mentions.js';
import { REFERENCES } from './muc-stanzas.js';
import { readReactions } from './reactions.js';
import { readMentions } from './relay.js';
import { originId, STANZA_IDS } from './stanza-ids.js';
import { type RoomReply, readReply, readThread } from './threads.js';

const STANZA_ERRORS = 'urn:ietf:params:xml:ns:xmpp-stanzas';

export type DirectAddressing = {
  id?: string;
  from: string;
  to: string;
  localpart: string;
};

export type DirectMessage = DirectAddressing & {
  kind: 'message';
  body: string;
  mentions: XmppMention[];
  messageId?: string;
  originId?: string;
  replaces?: string;
  oobUrl?: string;
  oobDesc?: string;
  thread?: string;
  reply?: RoomReply;
};

export type DirectRetraction = DirectAddressing & { kind: 'retraction'; retracts: string };

export type DirectReactions = DirectAddressing & { kind: 'reactions'; messageId: string; reactions: string[] };

export type DirectStanza = DirectMessage | DirectRetraction | DirectReactions;

export type DirectMessageRefusal =
  | 'item-not-found'
  | 'service-unavailable'
  | 'recipient-unavailable'
  | 'feature-not-implemented';

const REFUSAL_TYPES: Record<DirectMessageRefusal, string> = {
  'item-not-found': 'cancel',
  'service-unavailable': 'cancel',
  'recipient-unavailable': 'wait',
  'feature-not-implemented': 'cancel',
};

const readAddressing = (stanza: Element, domain: string): DirectAddressing | null => {
  if (!stanza.is('message') || stanza.attrs.type !== 'chat') {
    return null;
  }
  const from = String(stanza.attrs.from ?? '');
  const to = String(stanza.attrs.to ?? '');
  const bareTo = to.split('/')[0].toLowerCase();
  const at = bareTo.indexOf('@');
  if (!from || at <= 0 || bareTo.slice(at + 1) !== domain) {
    return null;
  }
  const id = stanza.attrs.id === undefined ? undefined : String(stanza.attrs.id);
  return { ...(id === undefined ? {} : { id }), from, to, localpart: bareTo.slice(0, at) };
};

const readOriginId = (stanza: Element): string | undefined => {
  const id = stanza.getChild('origin-id', STANZA_IDS)?.attrs.id;
  return id ? String(id) : undefined;
};

export const readDirectStanza = (stanza: Element, domain: string): DirectStanza | null => {
  const addressing = readAddressing(stanza, domain);
  if (!addressing) {
    return null;
  }
  const retracts = stanza.getChild('retract', RETRACTIONS)?.attrs.id;
  if (retracts) {
    return { ...addressing, kind: 'retraction', retracts: String(retracts) };
  }
  const reactions = readReactions(stanza);
  if (reactions) {
    return { ...addressing, kind: 'reactions', ...reactions };
  }
  const body = stanza.getChildText('body') ?? '';
  const oobUrl = readOobUrl(stanza);
  if (!body.trim() && !oobUrl) {
    return null;
  }
  const oobDesc = oobUrl ? readOobDesc(stanza) : undefined;
  const origin = readOriginId(stanza);
  const messageId = addressing.id || origin;
  const replaces = readCorrectedId(stanza);
  const thread = readThread(stanza);
  const reply = readReply(stanza, body);
  return {
    ...addressing,
    kind: 'message',
    body,
    mentions: readMentions(stanza),
    ...(messageId ? { messageId } : {}),
    ...(origin || messageId ? { originId: origin ?? messageId } : {}),
    ...(replaces ? { replaces } : {}),
    ...(oobUrl ? { oobUrl } : {}),
    ...(oobDesc ? { oobDesc } : {}),
    ...(thread ? { thread } : {}),
    ...(reply ? { reply } : {}),
  };
};

export const chatMessage = (
  from: string,
  to: string,
  body: string,
  mentions: XmppMention[] = [],
  id?: string,
  extra: Element[] = [],
): Element =>
  xml(
    'message',
    { from, to, type: 'chat', ...(id ? { id } : {}) },
    xml('body', {}, body),
    ...mentions.map(({ begin, end, jid }) =>
      xml('reference', {
        xmlns: REFERENCES,
        type: 'mention',
        begin: String(begin),
        end: String(end),
        uri: `xmpp:${jid}`,
      }),
    ),
    ...(id ? [originId(id)] : []),
    ...extra,
  );

export const chatFileMessage = (
  from: string,
  to: string,
  url: string,
  id?: string,
  extra: Element[] = [],
  desc?: string,
): Element =>
  xml(
    'message',
    { from, to, type: 'chat', ...(id ? { id } : {}) },
    xml('body', {}, url),
    oobLink(url, desc),
    ...(id ? [originId(id)] : []),
    ...extra,
  );

export const refusal = (message: DirectAddressing, condition: DirectMessageRefusal, text?: string): Element =>
  xml(
    'message',
    { from: message.to, to: message.from, type: 'error', ...(message.id === undefined ? {} : { id: message.id }) },
    xml(
      'error',
      { type: REFUSAL_TYPES[condition] },
      xml(condition, { xmlns: STANZA_ERRORS }),
      ...(text ? [xml('text', { xmlns: STANZA_ERRORS, 'xml:lang': 'en' }, text)] : []),
    ),
  );
