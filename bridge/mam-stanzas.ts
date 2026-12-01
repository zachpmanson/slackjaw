import { xml } from '@xmpp/component';
import type { Element } from '@xmpp/xml';

export const MAM = 'urn:xmpp:mam:2';
const RSM = 'http://jabber.org/protocol/rsm';
const FORWARD = 'urn:xmpp:forward:0';
const DELAY = 'urn:xmpp:delay';
const MUC_USER = 'http://jabber.org/protocol/muc#user';

export type ArchiveRequest = {
  start: Date;
  before: string;
  max: number;
};

export type ArchivedStanza = {
  queryId: string;
  stanzaId: string;
  sentAt: Date;
  message: Element;
  realJid?: string;
};

export type ArchiveFin = {
  complete: boolean;
  first?: string;
};

export const archiveQuery = (from: string, room: string, queryId: string, request: ArchiveRequest): Element =>
  xml(
    'iq',
    { from, to: room, type: 'set' },
    xml(
      'query',
      { xmlns: MAM, queryid: queryId },
      xml(
        'x',
        { xmlns: 'jabber:x:data', type: 'submit' },
        xml('field', { var: 'FORM_TYPE', type: 'hidden' }, xml('value', {}, MAM)),
        xml('field', { var: 'start' }, xml('value', {}, request.start.toISOString())),
      ),
      xml('set', { xmlns: RSM }, xml('max', {}, String(request.max)), xml('before', {}, request.before)),
    ),
  );

export const readArchivedStanza = (stanza: Element): ArchivedStanza | null => {
  if (!stanza.is('message')) {
    return null;
  }
  const result = stanza.getChild('result', MAM);
  const forwarded = result?.getChild('forwarded', FORWARD);
  const message = forwarded?.getChild('message');
  const stamp = forwarded?.getChild('delay', DELAY)?.attrs.stamp;
  const queryId = result?.attrs.queryid;
  const stanzaId = result?.attrs.id;
  if (!message || !stamp || !queryId || !stanzaId) {
    return null;
  }
  const sentAt = new Date(String(stamp));
  if (Number.isNaN(sentAt.getTime())) {
    return null;
  }
  const realJid = message.getChild('x', MUC_USER)?.getChild('item')?.attrs.jid;
  return {
    queryId: String(queryId),
    stanzaId: String(stanzaId),
    sentAt,
    message,
    ...(realJid ? { realJid: String(realJid) } : {}),
  };
};

export const readArchiveFin = (response: Element): ArchiveFin => {
  const fin = response.getChild('fin', MAM);
  const first = fin?.getChild('set', RSM)?.getChildText('first');
  return { complete: fin?.attrs.complete === 'true', ...(first ? { first } : {}) };
};

export const delay = (stamp: Date, from: string): Element =>
  xml('delay', { xmlns: DELAY, stamp: stamp.toISOString(), from });
