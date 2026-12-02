import assert from 'node:assert';
import { describe, it } from 'node:test';
import { xml } from '@xmpp/component';
import {
  fileMessage,
  HTTP_UPLOAD,
  offersHttpUpload,
  readDiscoItems,
  readOobDesc,
  readOobUrl,
  readSlot,
  slotRequest,
} from '../../bridge/file-stanzas.js';

const slot = (...putHeaders: ReturnType<typeof xml>[]) =>
  xml(
    'iq',
    { type: 'result' },
    xml(
      'slot',
      { xmlns: HTTP_UPLOAD },
      xml('put', { url: 'https://up.example/put/a.png' }, ...putHeaders),
      xml('get', { url: 'https://up.example/get/a.png' }),
    ),
  );

describe('XEP-0363 stanzas', () => {
  it('requests a slot with the file name, size and type', () => {
    const request = slotRequest('alice@user.example/slackjaw', 'upload.example', {
      filename: 'a.png',
      size: 42,
      contentType: 'image/png',
    });
    assert.equal(
      request.toString(),
      '<iq from="alice@user.example/slackjaw" to="upload.example" type="get"><request xmlns="urn:xmpp:http:upload:0" filename="a.png" size="42" content-type="image/png"/></iq>',
    );
  });

  it('reads the put and get URLs and keeps only the allowed put headers', () => {
    const read = readSlot(
      slot(
        xml('header', { name: 'Authorization' }, 'Basic abc\r\n'),
        xml('header', { name: 'Cookie' }, 'a=b'),
        xml('header', { name: 'Host' }, 'evil.example'),
      ),
    );
    assert.deepEqual(read, {
      putUrl: 'https://up.example/put/a.png',
      getUrl: 'https://up.example/get/a.png',
      putHeaders: { Authorization: 'Basic abc', Cookie: 'a=b' },
    });
  });

  it('fails on a slot without URLs', () => {
    assert.throws(() => readSlot(xml('iq', { type: 'result' }, xml('slot', { xmlns: HTTP_UPLOAD }))), /no slot URLs/);
  });

  it('finds the upload service among disco items', () => {
    const items = xml(
      'iq',
      { type: 'result' },
      xml(
        'query',
        { xmlns: 'http://jabber.org/protocol/disco#items' },
        xml('item', { jid: 'muc.example' }),
        xml('item', { jid: 'upload.example' }),
      ),
    );
    assert.deepEqual(readDiscoItems(items), ['muc.example', 'upload.example']);
    const info = (feature: string) =>
      xml(
        'iq',
        { type: 'result' },
        xml('query', { xmlns: 'http://jabber.org/protocol/disco#info' }, xml('feature', { var: feature })),
      );
    assert.equal(offersHttpUpload(info(HTTP_UPLOAD)), true);
    assert.equal(offersHttpUpload(info('http://jabber.org/protocol/muc')), false);
  });
});

describe('XEP-0066 out-of-band files', () => {
  it('sends the URL as the whole body and as an OOB link, so clients show the file inline', () => {
    assert.equal(
      fileMessage('alice@user.example/slackjaw', 'general@muc.example', 'https://up.example/a.png').toString(),
      '<message from="alice@user.example/slackjaw" to="general@muc.example" type="groupchat"><body>https://up.example/a.png</body><x xmlns="jabber:x:oob"><url>https://up.example/a.png</url></x></message>',
    );
  });

  it('tags a file message with its ID, so the room returns the ID it archived it under', () => {
    assert.equal(
      fileMessage('alice@user.example/slackjaw', 'general@muc.example', 'https://up.example/a.png', 'm1').toString(),
      '<message from="alice@user.example/slackjaw" to="general@muc.example" type="groupchat" id="m1"><body>https://up.example/a.png</body><x xmlns="jabber:x:oob"><url>https://up.example/a.png</url></x><origin-id xmlns="urn:xmpp:sid:0" id="m1"/></message>',
    );
  });

  it('puts a caption in the OOB link’s <desc>, keeping the URL as the whole body', () => {
    const message = fileMessage(
      'a@user.example/slackjaw',
      'r@muc.example',
      'https://up.example/a.png',
      'm1',
      [],
      ' chart ',
    );
    assert.equal(message.getChildText('body'), 'https://up.example/a.png');
    assert.equal(message.getChild('x', 'jabber:x:oob')?.getChildText('desc'), 'chart');
    assert.equal(readOobDesc(message), 'chart');
    const bare = fileMessage('a@user.example/slackjaw', 'r@muc.example', 'https://up.example/a.png', 'm1', [], ' ');
    assert.equal(bare.getChild('x', 'jabber:x:oob')?.getChild('desc'), undefined);
  });

  it('reads the OOB link of a message', () => {
    const message = xml(
      'message',
      {},
      xml('x', { xmlns: 'jabber:x:oob' }, xml('url', {}, ' https://up.example/a.png ')),
    );
    assert.equal(readOobUrl(message), 'https://up.example/a.png');
    assert.equal(readOobUrl(xml('message', {}, xml('body', {}, 'hi'))), undefined);
  });
});
