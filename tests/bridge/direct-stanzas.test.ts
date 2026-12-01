import assert from 'node:assert';
import { describe, it } from 'node:test';
import { xml } from '@xmpp/component';
import { chatFileMessage, chatMessage, readDirectMessage, refusal } from '../../bridge/direct-stanzas.js';

const DOMAIN = 'user.slack.example.org';

const chat = (attrs: Record<string, string>, ...children: ReturnType<typeof xml>[]) =>
  xml('message', { from: 'zach@chat.example.org/phone', to: `alice@${DOMAIN}`, type: 'chat', ...attrs }, ...children);

describe('readDirectMessage', () => {
  it('reads a chat message to a puppet, bare or with any resource', () => {
    const bare = readDirectMessage(chat({ id: 'm1' }, xml('body', {}, 'hi')), DOMAIN);
    assert.deepEqual(bare, {
      id: 'm1',
      from: 'zach@chat.example.org/phone',
      to: `alice@${DOMAIN}`,
      localpart: 'alice',
      body: 'hi',
      mentions: [],
    });
    const full = readDirectMessage(chat({ to: `Alice@${DOMAIN}/laptop` }, xml('body', {}, 'hi')), DOMAIN);
    assert.equal(full?.localpart, 'alice');
  });

  it('reads mention references', () => {
    const message = readDirectMessage(
      chat(
        {},
        xml('body', {}, 'hi bob'),
        xml('reference', {
          xmlns: 'urn:xmpp:reference:0',
          type: 'mention',
          begin: '3',
          end: '6',
          uri: `xmpp:bob@${DOMAIN}`,
        }),
      ),
      DOMAIN,
    );
    assert.deepEqual(message?.mentions, [{ begin: 3, end: 6, jid: `bob@${DOMAIN}` }]);
  });

  it('reads an out-of-band link, with or without a body', () => {
    const url = 'https://chat.example.org/upload/a.png';
    const oob = xml('x', { xmlns: 'jabber:x:oob' }, xml('url', {}, url));
    assert.equal(readDirectMessage(chat({}, xml('body', {}, url), oob), DOMAIN)?.oobUrl, url);
    assert.deepEqual(readDirectMessage(chat({}, oob), DOMAIN)?.body, '');
  });

  it('ignores chat states, receipts, errors, groupchat and other domains', () => {
    const ignored = [
      chat({}, xml('composing', { xmlns: 'http://jabber.org/protocol/chatstates' })),
      chat({}, xml('received', { xmlns: 'urn:xmpp:receipts', id: 'm1' })),
      chat({ type: 'error' }, xml('body', {}, 'hi')),
      chat({ type: 'groupchat' }, xml('body', {}, 'hi')),
      xml('message', { from: 'zach@chat.example.org', to: `alice@${DOMAIN}` }, xml('body', {}, 'hi')),
      chat({ to: DOMAIN }, xml('body', {}, 'hi')),
      chat({ to: 'alice@other.example.org' }, xml('body', {}, 'hi')),
      chat({}, xml('body', {}, '  ')),
    ];
    for (const stanza of ignored) {
      assert.equal(readDirectMessage(stanza, DOMAIN), null, stanza.toString());
    }
  });
});

describe('direct message stanzas', () => {
  it('builds a chat message with mention references', () => {
    assert.equal(
      chatMessage(`alice@${DOMAIN}/slackjaw`, 'zach@chat.example.org', 'hi bob', [
        { begin: 3, end: 6, jid: `bob@${DOMAIN}` },
      ]).toString(),
      `<message from="alice@${DOMAIN}/slackjaw" to="zach@chat.example.org" type="chat"><body>hi bob</body>` +
        `<reference xmlns="urn:xmpp:reference:0" type="mention" begin="3" end="6" uri="xmpp:bob@${DOMAIN}"/></message>`,
    );
  });

  it('refuses a message back to its sender with its id', () => {
    const message = readDirectMessage(chat({ id: 'm1' }, xml('body', {}, 'hi')), DOMAIN);
    assert.ok(message);
    assert.equal(
      refusal(message, 'item-not-found').toString(),
      `<message from="alice@${DOMAIN}" to="zach@chat.example.org/phone" type="error" id="m1">` +
        '<error type="cancel"><item-not-found xmlns="urn:ietf:params:xml:ns:xmpp-stanzas"/></error></message>',
    );
  });

  it('explains a refusal in text', () => {
    const message = readDirectMessage(chat({ id: 'm1' }, xml('body', {}, 'hi')), DOMAIN);
    assert.ok(message);
    assert.equal(
      refusal(message, 'feature-not-implemented', 'No bots').getChild('error')?.toString(),
      '<error type="cancel"><feature-not-implemented xmlns="urn:ietf:params:xml:ns:xmpp-stanzas"/>' +
        '<text xmlns="urn:ietf:params:xml:ns:xmpp-stanzas" xml:lang="en">No bots</text></error>',
    );
  });

  it('builds a chat message with an out-of-band link', () => {
    assert.equal(
      chatFileMessage(`alice@${DOMAIN}/slackjaw`, 'zach@chat.example.org', 'https://x.example/a.png').toString(),
      `<message from="alice@${DOMAIN}/slackjaw" to="zach@chat.example.org" type="chat">` +
        '<body>https://x.example/a.png</body><x xmlns="jabber:x:oob"><url>https://x.example/a.png</url></x></message>',
    );
  });
});
