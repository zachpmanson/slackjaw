import { xml } from '@xmpp/component';
import type { Element } from '@xmpp/xml';
import { originId } from './stanza-ids.js';

export const HTTP_UPLOAD = 'urn:xmpp:http:upload:0';
const DISCO_INFO = 'http://jabber.org/protocol/disco#info';
const DISCO_ITEMS = 'http://jabber.org/protocol/disco#items';
export const OOB = 'jabber:x:oob';
const PUT_HEADERS = new Set(['authorization', 'cookie', 'expires']);

export type UploadRequest = {
  filename: string;
  size: number;
  contentType: string;
};

export type UploadSlot = {
  putUrl: string;
  putHeaders: Record<string, string>;
  getUrl: string;
};

export const discoItemsRequest = (from: string, to: string): Element =>
  xml('iq', { from, to, type: 'get' }, xml('query', { xmlns: DISCO_ITEMS }));

export const discoInfoRequest = (from: string, to: string): Element =>
  xml('iq', { from, to, type: 'get' }, xml('query', { xmlns: DISCO_INFO }));

export const readDiscoItems = (response: Element): string[] =>
  (response.getChild('query', DISCO_ITEMS)?.getChildren('item') ?? [])
    .map((item) => String(item.attrs.jid ?? ''))
    .filter((jid) => jid.length > 0);

export const offersHttpUpload = (response: Element): boolean =>
  (response.getChild('query', DISCO_INFO)?.getChildren('feature') ?? []).some(
    (feature) => feature.attrs.var === HTTP_UPLOAD,
  );

export const slotRequest = (from: string, service: string, { filename, size, contentType }: UploadRequest): Element =>
  xml(
    'iq',
    { from, to: service, type: 'get' },
    xml('request', { xmlns: HTTP_UPLOAD, filename, size: String(size), 'content-type': contentType }),
  );

export const readSlot = (response: Element): UploadSlot => {
  const slot = response.getChild('slot', HTTP_UPLOAD);
  const put = slot?.getChild('put');
  const putUrl = String(put?.attrs.url ?? '');
  const getUrl = String(slot?.getChild('get')?.attrs.url ?? '');
  if (!putUrl || !getUrl) {
    throw new Error('Upload service sent no slot URLs');
  }
  const putHeaders: Record<string, string> = {};
  for (const header of put?.getChildren('header') ?? []) {
    const name = String(header.attrs.name ?? '');
    if (PUT_HEADERS.has(name.toLowerCase())) {
      putHeaders[name] = header.text().replace(/[\r\n]/g, '');
    }
  }
  return { putUrl, putHeaders, getUrl };
};

export const oobLink = (url: string, desc?: string): Element =>
  xml('x', { xmlns: OOB }, xml('url', {}, url), ...(desc?.trim() ? [xml('desc', {}, desc.trim())] : []));

export const fileMessage = (
  from: string,
  room: string,
  url: string,
  id?: string,
  extra: Element[] = [],
  desc?: string,
): Element =>
  xml(
    'message',
    { from, to: room, type: 'groupchat', ...(id ? { id } : {}) },
    xml('body', {}, url),
    oobLink(url, desc),
    ...extra,
    ...(id ? [originId(id)] : []),
  );

export const readOobUrl = (stanza: Element): string | undefined =>
  stanza.getChild('x', OOB)?.getChildText('url')?.trim() || undefined;

export const readOobDesc = (stanza: Element): string | undefined =>
  stanza.getChild('x', OOB)?.getChildText('desc')?.trim() || undefined;
