import { xml } from '@xmpp/component';
import type { Element } from '@xmpp/xml';

export const STANZA_IDS = 'urn:xmpp:sid:0';

export type Reflection = {
  messageId: string;
  room: string;
  to: string;
  stanzaId?: string;
  error?: string;
};

const bare = (jid: string): string => jid.split('/')[0].toLowerCase();

export const originId = (id: string): Element => xml('origin-id', { xmlns: STANZA_IDS, id });

export const readOriginId = (stanza: Element): string | undefined => {
  const id = stanza.getChild('origin-id', STANZA_IDS)?.attrs.id;
  return id ? String(id) : undefined;
};

export const readStanzaId = (stanza: Element, room: string): string | undefined => {
  const id = stanza.getChildren('stanza-id', STANZA_IDS).find((child) => bare(String(child.attrs.by ?? '')) === room)
    ?.attrs.id;
  return id ? String(id) : undefined;
};

const errorCondition = (stanza: Element): string =>
  stanza
    .getChild('error')
    ?.children.find(
      (child): child is Element =>
        typeof child !== 'string' &&
        child.attrs.xmlns === 'urn:ietf:params:xml:ns:xmpp-stanzas' &&
        child.name !== 'text',
    )?.name ?? 'unknown';

export const readReflection = (stanza: Element): Reflection | null => {
  if (!stanza.is('message') || (stanza.attrs.type !== 'groupchat' && stanza.attrs.type !== 'error')) {
    return null;
  }
  const messageId = String(stanza.getChild('origin-id', STANZA_IDS)?.attrs.id ?? stanza.attrs.id ?? '');
  if (!messageId) {
    return null;
  }
  const room = bare(String(stanza.attrs.from ?? ''));
  const to = String(stanza.attrs.to ?? '');
  if (stanza.attrs.type === 'error') {
    return { messageId, room, to, error: errorCondition(stanza) };
  }
  return { messageId, room, to, stanzaId: readStanzaId(stanza, room) };
};
