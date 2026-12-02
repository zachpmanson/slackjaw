import assert from 'node:assert';
import { describe, it } from 'node:test';
import { xml } from '@xmpp/component';
import { chatFileMessage, chatMessage, readDirectStanza, refusal } from '../../bridge/direct-stanzas.js';

const DOMAIN = 'user.slack.example.org';

const chat = (attrs: Record<string, string>, ...children: ReturnType<typeof xml>[]) =>
  xml('message', { from: 'zach@chat.example.org/phone', to: `alice@${DOMAIN}`, type: 'chat', ...attrs }, ...children);

describe('readDirectStanza', () => {
  it('reads a chat message to a puppet, bare or with any resource', () => {
    const bare = readDirectStanza(chat({ id: 'm1' }, xml('body', {}, 'hi')), DOMAIN);
    assert.deepEqual(bare, {
      id: 'm1',
      from: 'zach@chat.example.org/phone',
      to: `alice@${DOMAIN}`,
      localpart: 'alice',
      kind: 'message',
      body: 'hi',
      mentions: [],
      messageId: 'm1',
      originId: 'm1',
    });
    const full = readDirectStanza(chat({ to: `Alice@${DOMAIN}/laptop` }, xml('body', {}, 'hi')), DOMAIN);
    assert.equal(full?.localpart, 'alice');
  });

  it('reads mention references', () => {
    const message = readDirectStanza(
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
    assert.deepEqual(message?.kind === 'message' && message.mentions, [{ begin: 3, end: 6, jid: `bob@${DOMAIN}` }]);
  });

  it('reads an out-of-band link, with or without a body', () => {
    const url = 'https://chat.example.org/upload/a.png';
    const oob = xml('x', { xmlns: 'jabber:x:oob' }, xml('url', {}, url));
    const withBody = readDirectStanza(chat({}, xml('body', {}, url), oob), DOMAIN);
    assert.equal(withBody?.kind === 'message' && withBody.oobUrl, url);
    const linkOnly = readDirectStanza(chat({}, oob), DOMAIN);
    assert.equal(linkOnly?.kind === 'message' && linkOnly.body, '');
    const described = readDirectStanza(
      chat({}, xml('x', { xmlns: 'jabber:x:oob' }, xml('url', {}, url), xml('desc', {}, 'photo'))),
      DOMAIN,
    );
    assert.equal(described?.kind === 'message' && described.oobDesc, 'photo');
  });

  it('reads a message’s ids, correction, thread and reply', () => {
    const message = readDirectStanza(
      chat(
        { id: 'm2' },
        xml('body', {}, '> Alice: lunch?\nyes'),
        xml('origin-id', { xmlns: 'urn:xmpp:sid:0', id: 'o2' }),
        xml('replace', { xmlns: 'urn:xmpp:message-correct:0', id: 'm1' }),
        xml('thread', {}, '1700000000.000100'),
        xml('reply', { xmlns: 'urn:xmpp:reply:0', to: `alice@${DOMAIN}`, id: 'root' }),
        xml(
          'fallback',
          { xmlns: 'urn:xmpp:fallback:0', for: 'urn:xmpp:reply:0' },
          xml('body', { start: '0', end: '16' }),
        ),
      ),
      DOMAIN,
    );
    assert.ok(message?.kind === 'message');
    assert.deepEqual(
      [message.messageId, message.originId, message.replaces, message.thread, message.reply],
      ['m2', 'o2', 'm1', '1700000000.000100', { id: 'root', fallback: [{ start: 0, end: 16 }] }],
    );
    const originOnly = readDirectStanza(
      chat({}, xml('body', {}, 'hi'), xml('origin-id', { xmlns: 'urn:xmpp:sid:0', id: 'o3' })),
      DOMAIN,
    );
    assert.ok(originOnly?.kind === 'message');
    assert.deepEqual([originOnly.messageId, originOnly.originId], ['o3', 'o3']);
  });

  it('reads a retraction instead of its fallback body', () => {
    const retraction = readDirectStanza(
      chat(
        { id: 'x1' },
        xml('retract', { xmlns: 'urn:xmpp:message-retract:1', id: 'm1' }),
        xml('body', {}, '/me retracted a message'),
      ),
      DOMAIN,
    );
    assert.equal(retraction?.kind, 'retraction');
    assert.equal(retraction?.kind === 'retraction' && retraction.retracts, 'm1');
  });

  it('reads a set of reactions, including an empty one', () => {
    const reactions = readDirectStanza(
      chat(
        {},
        xml(
          'reactions',
          { xmlns: 'urn:xmpp:reactions:0', id: 'm1' },
          xml('reaction', {}, '👍'),
          xml('reaction', {}, '👍'),
          xml('reaction', {}, '🎉'),
        ),
      ),
      DOMAIN,
    );
    assert.ok(reactions?.kind === 'reactions');
    assert.deepEqual([reactions.messageId, reactions.reactions], ['m1', ['👍', '🎉']]);
    const none = readDirectStanza(chat({}, xml('reactions', { xmlns: 'urn:xmpp:reactions:0', id: 'm1' })), DOMAIN);
    assert.ok(none?.kind === 'reactions');
    assert.deepEqual(none.reactions, []);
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
      assert.equal(readDirectStanza(stanza, DOMAIN), null, stanza.toString());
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

  it('gives a chat message an id, the same origin-id and extra elements', () => {
    assert.equal(
      chatMessage(`alice@${DOMAIN}/slackjaw`, 'zach@chat.example.org', 'hi', [], 'abc', [
        xml('thread', {}, '1700000000.000100'),
      ]).toString(),
      `<message from="alice@${DOMAIN}/slackjaw" to="zach@chat.example.org" type="chat" id="abc"><body>hi</body>` +
        '<origin-id xmlns="urn:xmpp:sid:0" id="abc"/><thread>1700000000.000100</thread></message>',
    );
  });

  it('refuses a message back to its sender with its id', () => {
    const message = readDirectStanza(chat({ id: 'm1' }, xml('body', {}, 'hi')), DOMAIN);
    assert.ok(message);
    assert.equal(
      refusal(message, 'item-not-found').toString(),
      `<message from="alice@${DOMAIN}" to="zach@chat.example.org/phone" type="error" id="m1">` +
        '<error type="cancel"><item-not-found xmlns="urn:ietf:params:xml:ns:xmpp-stanzas"/></error></message>',
    );
  });

  it('explains a refusal in text', () => {
    const message = readDirectStanza(chat({ id: 'm1' }, xml('body', {}, 'hi')), DOMAIN);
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
