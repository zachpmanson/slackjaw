import { xml } from '@xmpp/component';
import type { Element } from '@xmpp/xml';

export const CORRECTIONS = 'urn:xmpp:message-correct:0';
export const RETRACTIONS = 'urn:xmpp:message-retract:1';
export const MODERATION = 'urn:xmpp:message-moderate:1';
const FALLBACKS = 'urn:xmpp:fallback:0';
const HINTS = 'urn:xmpp:hints';
const OCCUPANT_ID = 'urn:xmpp:occupant-id:0';

export const RETRACTION_FALLBACK = "/me retracted a previous message, but it's unsupported by your client.";

export type RoomRetraction = {
  room: string;
  nick: string;
  occupantId?: string;
  id: string;
  moderated: boolean;
};

export const correctionOf = (originId: string): Element => xml('replace', { xmlns: CORRECTIONS, id: originId });

export const retractionOf = (stanzaId: string): Element[] => [
  xml('retract', { xmlns: RETRACTIONS, id: stanzaId }),
  xml('fallback', { xmlns: FALLBACKS, for: RETRACTIONS }),
  xml('store', { xmlns: HINTS }),
];

export const readCorrectedId = (stanza: Element): string | undefined => {
  const id = stanza.getChild('replace', CORRECTIONS)?.attrs.id;
  return id ? String(id) : undefined;
};

export const isRetraction = (stanza: Element): boolean => !!stanza.getChild('retract', RETRACTIONS);

export const readOccupantId = (stanza: Element): string | undefined => {
  const id = stanza.getChild('occupant-id', OCCUPANT_ID)?.attrs.id;
  return id ? String(id) : undefined;
};

export const readMessageId = (stanza: Element): string | undefined => {
  const id = stanza.attrs.id ?? stanza.getChild('origin-id', 'urn:xmpp:sid:0')?.attrs.id;
  return id ? String(id) : undefined;
};

export const occupantKey = (nick: string, occupantId?: string, jid?: string): string =>
  occupantId ? `${nick} occupant ${occupantId}` : jid ? `${nick} jid ${jid.split('/')[0].toLowerCase()}` : nick;

const splitJid = (jid: string): { bare: string; resource?: string } => {
  const slash = jid.indexOf('/');
  return slash === -1
    ? { bare: jid.toLowerCase() }
    : { bare: jid.slice(0, slash).toLowerCase(), resource: jid.slice(slash + 1) };
};

export const readRoomRetraction = (
  stanza: Element,
  ownNicks: ReadonlyMap<string, ReadonlySet<string>>,
): RoomRetraction | null => {
  const retract = stanza.getChild('retract', RETRACTIONS);
  const id = retract?.attrs.id;
  if (!stanza.is('message') || stanza.attrs.type !== 'groupchat' || !retract || !id) {
    return null;
  }
  if (stanza.getChild('delay', 'urn:xmpp:delay')) {
    return null;
  }
  const from = splitJid(String(stanza.attrs.from ?? ''));
  const moderation = retract.getChild('moderated', MODERATION);
  const by = moderation ? splitJid(String(moderation.attrs.by ?? '')) : undefined;
  const nick = from.resource ?? (by?.bare === from.bare ? by.resource : undefined);
  const roomNicks = ownNicks.get(from.bare);
  if (nick === undefined || !roomNicks || roomNicks.has(nick)) {
    return null;
  }
  const occupantId = readOccupantId(stanza);
  return {
    room: from.bare,
    nick,
    ...(occupantId ? { occupantId } : {}),
    id: String(id),
    moderated: from.resource === undefined,
  };
};
