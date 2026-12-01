import { xml } from '@xmpp/component';
import type { Element } from '@xmpp/xml';
import type { XmppMention } from './mentions.js';
import { originId } from './stanza-ids.js';
import { avatarUpdate } from './vcard-stanzas.js';

const MUC = 'http://jabber.org/protocol/muc';
const MUC_USER = `${MUC}#user`;
const MUC_OWNER = `${MUC}#owner`;
const MUC_ADMIN = `${MUC}#admin`;
const DATA_FORMS = 'jabber:x:data';
const STANZA_ERRORS = 'urn:ietf:params:xml:ns:xmpp-stanzas';
export const REFERENCES = 'urn:xmpp:reference:0';

export type Affiliation = 'owner' | 'member' | 'none';

export type JoinResult =
  | { kind: 'joined' | 'created'; nick: string }
  | { kind: 'conflict' }
  | { kind: 'refused'; condition: string };

export const bareJid = (jid: string): string => jid.split('/')[0].toLowerCase();

export const joinPresence = (from: string, room: string, nick: string, photoHash?: string): Element =>
  xml(
    'presence',
    { from, to: `${room}/${nick}` },
    xml('x', { xmlns: MUC }, xml('history', { maxstanzas: '0' })),
    ...(photoHash ? [avatarUpdate(photoHash)] : []),
  );

export const leavePresence = (from: string, room: string, nick: string): Element =>
  xml('presence', { from, to: `${room}/${nick}`, type: 'unavailable' });

export const groupchatMessage = (
  from: string,
  room: string,
  body: string,
  mentions: XmppMention[] = [],
  id?: string,
  extra: Element[] = [],
): Element =>
  xml(
    'message',
    { from, to: room, type: 'groupchat', ...(id ? { id } : {}) },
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
    ...extra,
    ...(id ? [originId(id)] : []),
  );

export const configFormRequest = (from: string, room: string): Element =>
  xml('iq', { from, type: 'get', to: room }, xml('query', { xmlns: MUC_OWNER }));

export const findConfigForm = (response: Element): Element | undefined =>
  response.getChild('query', MUC_OWNER)?.getChild('x', DATA_FORMS);

const submittableFields = (form: Element): Element[] =>
  form.getChildren('field').filter((field) => field.attrs.var && field.attrs.type !== 'fixed');

export const missingConfigFields = (form: Element, values: Record<string, string>): string[] => {
  const present = new Set(submittableFields(form).map((field) => String(field.attrs.var)));
  return Object.keys(values).filter((name) => !present.has(name));
};

const BOOLEAN_SPELLINGS: Record<string, string> = { true: '1', false: '0' };

const comparable = (field: Element, value: string): string =>
  field.attrs.type === 'boolean' ? (BOOLEAN_SPELLINGS[value] ?? value) : value;

export const changedConfigFields = (form: Element, values: Record<string, string>): string[] =>
  submittableFields(form)
    .filter((field) => {
      const wanted = values[String(field.attrs.var)];
      if (wanted === undefined) {
        return false;
      }
      const current = field.getChildren('value').map((value) => value.text());
      return current.length !== 1 || comparable(field, current[0]) !== comparable(field, wanted);
    })
    .map((field) => String(field.attrs.var));

export const configFormSubmit = (
  from: string,
  room: string,
  form: Element,
  values: Record<string, string>,
): Element => {
  const fields = submittableFields(form).map((field) => {
    const name = String(field.attrs.var);
    const override = values[name];
    const current = field.getChildren('value').map((value) => value.text());
    const submitted = override === undefined ? current : [override];
    return xml('field', { var: name }, ...submitted.map((value) => xml('value', {}, value)));
  });
  return xml(
    'iq',
    { from, type: 'set', to: room },
    xml('query', { xmlns: MUC_OWNER }, xml('x', { xmlns: DATA_FORMS, type: 'submit' }, ...fields)),
  );
};

export const affiliationChange = (from: string, room: string, jid: string, affiliation: Affiliation): Element =>
  xml('iq', { from, type: 'set', to: room }, xml('query', { xmlns: MUC_ADMIN }, xml('item', { affiliation, jid })));

export const directInvite = (from: string, room: string, jid: string, reason: string): Element =>
  xml('message', { from, to: jid }, xml('x', { xmlns: 'jabber:x:conference', jid: room, reason }));

export const readJoinPresence = (stanza: Element): JoinResult | null => {
  if (!stanza.is('presence')) {
    return null;
  }
  if (stanza.attrs.type === 'error') {
    const condition =
      stanza.getChild('error')?.children.find((child): child is Element => {
        return typeof child !== 'string' && child.attrs.xmlns === STANZA_ERRORS && child.name !== 'text';
      })?.name ?? 'unknown';
    return condition === 'conflict' ? { kind: 'conflict' } : { kind: 'refused', condition };
  }
  if (stanza.attrs.type === 'unavailable') {
    return null;
  }
  const codes = (stanza.getChild('x', MUC_USER)?.getChildren('status') ?? []).map((status) => status.attrs.code);
  if (!codes.includes('110')) {
    return null;
  }
  const from = String(stanza.attrs.from ?? '');
  const nick = from.slice(from.indexOf('/') + 1);
  return { kind: codes.includes('201') ? 'created' : 'joined', nick };
};

export const ROOM_AFFILIATIONS = ['owner', 'admin', 'member', 'outcast'] as const;

export type RoomAffiliation = (typeof ROOM_AFFILIATIONS)[number];

export const affiliationListRequest = (from: string, room: string, affiliation: RoomAffiliation): Element =>
  xml('iq', { from, type: 'get', to: room }, xml('query', { xmlns: MUC_ADMIN }, xml('item', { affiliation })));

export const readAffiliationList = (response: Element): string[] =>
  (response.getChild('query', MUC_ADMIN)?.getChildren('item') ?? [])
    .map((item) => bareJid(String(item.attrs.jid ?? '')))
    .filter((jid) => jid.length > 0);

export const mediatedInvite = (from: string, room: string, jid: string, reason: string): Element =>
  xml(
    'message',
    { from, to: room },
    xml('x', { xmlns: MUC_USER }, xml('invite', { to: jid }, xml('reason', {}, reason))),
  );
