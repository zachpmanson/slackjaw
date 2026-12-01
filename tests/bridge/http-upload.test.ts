import assert from 'node:assert';
import { describe, it } from 'node:test';
import { xml } from '@xmpp/component';
import type { Element } from '@xmpp/xml';
import type { Fetcher } from '../../bridge/downloads.js';
import { HTTP_UPLOAD } from '../../bridge/file-stanzas.js';
import { HttpUpload, type IqRequest } from '../../bridge/http-upload.js';

const FILE = { filename: 'a.png', contentType: 'image/png', data: Buffer.from('png') };
const PUPPET = 'alice@user.example/slackjaw';

const slotFor = (iq: Element) =>
  xml(
    'iq',
    { type: 'result' },
    xml(
      'slot',
      { xmlns: HTTP_UPLOAD },
      xml('put', { url: `https://up.example/put/${iq.attrs.to}` }, xml('header', { name: 'Authorization' }, 'Basic x')),
      xml('get', { url: `https://up.example/get/${iq.attrs.to}` }),
    ),
  );

const fakeServer = (uploadService = 'upload.example') => {
  const asked: string[] = [];
  const request: IqRequest = async (iq) => {
    const child = iq.children[0] as Element;
    asked.push(`${iq.attrs.from} ${child.name} ${child.attrs.xmlns} ${iq.attrs.to}`);
    if (child.name === 'request') {
      return slotFor(iq);
    }
    if (child.attrs.xmlns === 'http://jabber.org/protocol/disco#items') {
      return xml(
        'iq',
        { type: 'result' },
        xml(
          'query',
          { xmlns: child.attrs.xmlns },
          xml('item', { jid: 'muc.example' }),
          xml('item', { jid: uploadService }),
        ),
      );
    }
    const features = iq.attrs.to === uploadService ? [xml('feature', { var: HTTP_UPLOAD })] : [];
    return xml('iq', { type: 'result' }, xml('query', { xmlns: child.attrs.xmlns }, ...features));
  };
  return { asked, request };
};

const recordingFetcher = (status = 200) => {
  const puts: { url: string; init?: RequestInit }[] = [];
  const fetcher: Fetcher = async (url, init) => {
    puts.push({ url: String(url), init });
    return new Response(null, { status });
  };
  return { puts, fetcher };
};

describe('HttpUpload', () => {
  it('asks for the slot as the sender, puts the bytes, and returns the get URL', async () => {
    const server = fakeServer();
    const http = recordingFetcher();
    const upload = new HttpUpload(server.request, 'user.example', { service: 'upload.example' }, http.fetcher);
    assert.equal(await upload.upload(PUPPET, FILE), 'https://up.example/get/upload.example');
    assert.deepEqual(server.asked, [`${PUPPET} request ${HTTP_UPLOAD} upload.example`]);
    assert.equal(http.puts[0].url, 'https://up.example/put/upload.example');
    assert.equal(http.puts[0].init?.method, 'PUT');
    assert.deepEqual(http.puts[0].init?.headers, { Authorization: 'Basic x', 'content-type': 'image/png' });
    assert.deepEqual(Buffer.from(http.puts[0].init?.body as Uint8Array), FILE.data);
  });

  it('discovers the upload service once, as the bridge', async () => {
    const server = fakeServer();
    const upload = new HttpUpload(
      server.request,
      'user.example',
      { discoverOn: 'example' },
      recordingFetcher().fetcher,
    );
    await upload.upload(PUPPET, FILE);
    await upload.upload(PUPPET, FILE);
    assert.deepEqual(server.asked, [
      'user.example query http://jabber.org/protocol/disco#items example',
      'user.example query http://jabber.org/protocol/disco#info example',
      'user.example query http://jabber.org/protocol/disco#info muc.example',
      'user.example query http://jabber.org/protocol/disco#info upload.example',
      `${PUPPET} request ${HTTP_UPLOAD} upload.example`,
      `${PUPPET} request ${HTTP_UPLOAD} upload.example`,
    ]);
  });

  it('fails without an upload service, and looks again next time', async () => {
    const server = fakeServer('nothing.example');
    const upload = new HttpUpload(
      async (iq) => {
        const response = await server.request(iq);
        return iq.attrs.to === 'nothing.example' ? xml('iq', { type: 'result' }, xml('query')) : response;
      },
      'user.example',
      { discoverOn: 'example' },
      recordingFetcher().fetcher,
    );
    await assert.rejects(upload.upload(PUPPET, FILE), /No XEP-0363 upload service on example/);
    await assert.rejects(upload.upload(PUPPET, FILE), /No XEP-0363 upload service/);
    assert.equal(server.asked.filter((line) => line.includes('disco#items')).length, 2);
  });

  it('fails when the put is refused', async () => {
    const upload = new HttpUpload(
      fakeServer().request,
      'user.example',
      { service: 'upload.example' },
      recordingFetcher(413).fetcher,
    );
    await assert.rejects(upload.upload(PUPPET, FILE), /HTTP 413/);
  });
});
