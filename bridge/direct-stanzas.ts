import { xml } from '@xmpp/component';
import type { Element } from '@xmpp/xml';
import { OOB, readOobUrl } from './file-stanzas.js';
import type { XmppMention } from './mentions.js';
import { REFERENCES } from './muc-stanzas.js';
import { readMentions } from './relay.js';

const STANZA_ERRORS = 'urn:ietf:params:xml:ns:xmpp-stanzas';

export type DirectMessage = {
  id?: string;
  from: string;
  to: string;
  localpart: string;
  body: string;
  mentions: XmppMention[];
  oobUrl?: string;
};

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

export const readDirectMessage = (stanza: Element, domain: string): DirectMessage | null => {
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
  const body = stanza.getChildText('body') ?? '';
  const oobUrl = readOobUrl(stanza);
  if (!body.trim() && !oobUrl) {
    return null;
  }
  const id = stanza.attrs.id === undefined ? undefined : String(stanza.attrs.id);
  return {
    id,
    from,
    to,
    localpart: bareTo.slice(0, at),
    body,
    mentions: readMentions(stanza),
    ...(oobUrl ? { oobUrl } : {}),
  };
};

export const chatMessage = (from: string, to: string, body: string, mentions: XmppMention[] = []): Element =>
  xml(
    'message',
    { from, to, type: 'chat' },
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
  );

export const chatFileMessage = (from: string, to: string, url: string): Element =>
  xml('message', { from, to, type: 'chat' }, xml('body', {}, url), xml('x', { xmlns: OOB }, xml('url', {}, url)));

export const refusal = (message: DirectMessage, condition: DirectMessageRefusal, text?: string): Element =>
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
