import assert from 'node:assert';
import { describe, it } from 'node:test';
import { xml } from '@xmpp/component';
import { decodeSlackEntities, escapeForSlack, readRoomMessage, shouldRelaySlackMessage } from '../../bridge/relay.js';

const CHANNEL = 'C0BRIDGE';
const ROOM = 'bridge@conference.example.org';
const OTHER_ROOM = 'other@conference.example.org';
const OWN_NICKS = new Map([
  [ROOM, new Set(['slack', 'Zach'])],
  [OTHER_ROOM, new Set(['slack_'])],
]);

const groupchat = (from: string, body: string, ...extra: ReturnType<typeof xml>[]) =>
  xml('message', { from, type: 'groupchat' }, xml('body', {}, body), ...extra);

const OWN = { userId: 'USLACKJAW', botId: 'BSLACKJAW', appId: 'ASLACKJAW' };

describe('shouldRelaySlackMessage', () => {
  it('relays a person posting', () => {
    assert.equal(shouldRelaySlackMessage({ channel: CHANNEL, user: 'U1', text: 'hi' }, OWN), true);
  });

  it('never relays its own posts back, however they are marked', () => {
    const own = { channel: CHANNEL, text: 'hi', subtype: 'bot_message', username: 'alice' };
    assert.equal(shouldRelaySlackMessage({ ...own, bot_id: 'BSLACKJAW' }, OWN), false);
    assert.equal(shouldRelaySlackMessage({ ...own, bot_id: 'BOTHER', app_id: 'ASLACKJAW' }, OWN), false);
    assert.equal(
      shouldRelaySlackMessage(
        { ...own, bot_id: 'BOTHER', bot_profile: { name: 'slackjaw', app_id: 'ASLACKJAW' } },
        OWN,
      ),
      false,
    );
    assert.equal(shouldRelaySlackMessage({ channel: CHANNEL, user: 'USLACKJAW', text: 'hi' }, OWN), false);
  });

  it('relays other bots, from apps and from incoming webhooks', () => {
    assert.equal(
      shouldRelaySlackMessage(
        { channel: CHANNEL, user: 'UGITHUB', bot_id: 'BGITHUB', app_id: 'AGITHUB', text: 'hi' },
        OWN,
      ),
      true,
    );
    assert.equal(
      shouldRelaySlackMessage(
        { channel: CHANNEL, subtype: 'bot_message', bot_id: 'BHOOK', username: 'CI', text: 'hi' },
        OWN,
      ),
      true,
    );
  });

  it('relays a bot post whose content is only blocks or attachments', () => {
    assert.equal(
      shouldRelaySlackMessage({ channel: CHANNEL, bot_id: 'BJIRA', text: '', attachments: [{ fallback: 'x' }] }, OWN),
      true,
    );
    assert.equal(
      shouldRelaySlackMessage({ channel: CHANNEL, bot_id: 'BJIRA', blocks: [{ type: 'section' }] }, OWN),
      true,
    );
    assert.equal(shouldRelaySlackMessage({ channel: CHANNEL, bot_id: 'BJIRA', text: '' }, OWN), false);
  });

  it('skips edits and deletes, from people and bots', () => {
    assert.equal(
      shouldRelaySlackMessage({ channel: CHANNEL, user: 'U1', text: 'hi', subtype: 'message_changed' }, OWN),
      false,
    );
    assert.equal(
      shouldRelaySlackMessage({ channel: CHANNEL, bot_id: 'B1', text: 'hi', subtype: 'message_deleted' }, OWN),
      false,
    );
  });

  it('relays shared files, with or without text', () => {
    const file = { id: 'F1', name: 'a.png' };
    assert.equal(
      shouldRelaySlackMessage({ channel: CHANNEL, user: 'U1', text: '', subtype: 'file_share', files: [file] }, OWN),
      true,
    );
    assert.equal(shouldRelaySlackMessage({ channel: CHANNEL, user: 'U1', files: [file] }, OWN), true);
    assert.equal(shouldRelaySlackMessage({ channel: CHANNEL, user: 'U1', text: '', files: [] }, OWN), false);
  });

  it('never relays back a file it uploaded from XMPP', () => {
    const upload = {
      channel: CHANNEL,
      user: 'USLACKJAW',
      text: 'File from Bob',
      subtype: 'file_share',
      files: [{ id: 'F9', name: 'a.png' }],
    };
    assert.equal(shouldRelaySlackMessage(upload, OWN), false);
  });

  it('relays thread replies sent to the channel', () => {
    assert.equal(
      shouldRelaySlackMessage({ channel: CHANNEL, user: 'U1', text: 'hi', subtype: 'thread_broadcast' }, OWN),
      true,
    );
  });
});

describe('text conversion', () => {
  it('decodes Slack entities', () => {
    assert.equal(decodeSlackEntities('a &lt; b &amp;&amp; c &gt; d'), 'a < b && c > d');
  });

  it('escapes XMPP text for Slack', () => {
    assert.equal(escapeForSlack('a < b & c > d'), 'a &lt; b &amp; c &gt; d');
  });
});

describe('readRoomMessage', () => {
  it('reads a live message from another occupant, with its room', () => {
    assert.deepEqual(readRoomMessage(groupchat(`${ROOM}/alice`, 'hello'), OWN_NICKS), {
      room: ROOM,
      nick: 'alice',
      body: 'hello',
      mentions: [],
    });
  });

  it('reads the out-of-band link of a shared file', () => {
    const oob = xml('x', { xmlns: 'jabber:x:oob' }, xml('url', {}, 'https://chat.example.org/upload/a.png'));
    assert.equal(
      readRoomMessage(groupchat(`${ROOM}/alice`, 'https://chat.example.org/upload/a.png', oob), OWN_NICKS)?.oobUrl,
      'https://chat.example.org/upload/a.png',
    );
  });

  it('reads a shared file’s caption from its <desc>', () => {
    const url = 'https://chat.example.org/upload/a.png';
    const oob = xml('x', { xmlns: 'jabber:x:oob' }, xml('url', {}, url), xml('desc', {}, ' the chart '));
    const message = readRoomMessage(groupchat(`${ROOM}/alice`, `the chart\n${url}`, oob), OWN_NICKS);
    assert.equal(message?.oobDesc, 'the chart');
  });

  it('reads mention references, and drops other reference types and broken offsets', () => {
    const reference = (attrs: Record<string, string>) => xml('reference', { xmlns: 'urn:xmpp:reference:0', ...attrs });
    const message = groupchat(
      `${ROOM}/alice`,
      'hi Zach',
      reference({ type: 'mention', begin: '3', end: '7', uri: 'xmpp:zach@user.slack.example.org' }),
      reference({ type: 'data', begin: '0', end: '2', uri: 'https://example.org' }),
      reference({ type: 'mention', begin: '5', end: '2', uri: 'xmpp:bob@example.org' }),
    );
    assert.deepEqual(readRoomMessage(message, OWN_NICKS)?.mentions, [
      { begin: 3, end: 7, jid: 'zach@user.slack.example.org' },
    ]);
  });

  it('reads the ID the room gave the message, and no other', () => {
    const stanzaId = (by: string, id: string) => xml('stanza-id', { xmlns: 'urn:xmpp:sid:0', by, id });
    const message = groupchat(`${ROOM}/alice`, 'hi', stanzaId('alice@example.org', 'hers'), stanzaId(ROOM, 'rooms'));
    assert.equal(readRoomMessage(message, OWN_NICKS)?.stanzaId, 'rooms');
    assert.equal(readRoomMessage(groupchat(`${ROOM}/alice`, 'hi'), OWN_NICKS)?.stanzaId, undefined);
  });

  it('reads the thread and the reply', () => {
    const message = groupchat(
      `${ROOM}/alice`,
      '> Zach: hi\nhello',
      xml('thread', {}, '1700000000.000100'),
      xml('reply', { xmlns: 'urn:xmpp:reply:0', to: `${ROOM}/Zach`, id: 'root-id' }),
      xml(
        'fallback',
        { xmlns: 'urn:xmpp:fallback:0', for: 'urn:xmpp:reply:0' },
        xml('body', { start: '0', end: '11' }),
      ),
    );
    const read = readRoomMessage(message, OWN_NICKS);
    assert.equal(read?.thread, '1700000000.000100');
    assert.deepEqual(read?.reply, { id: 'root-id', fallback: [{ start: 0, end: 11 }] });
  });

  it('skips the echo of its own messages, from the bridge and from Slack senders it speaks for', () => {
    assert.equal(readRoomMessage(groupchat(`${ROOM}/slack`, 'hello'), OWN_NICKS), null);
    assert.equal(readRoomMessage(groupchat(`${ROOM}/Zach`, 'hello'), OWN_NICKS), null);
    assert.equal(readRoomMessage(groupchat(`${OTHER_ROOM}/slack_`, 'hello'), OWN_NICKS), null);
  });

  it('relays a person whose nick is the bridge nick of another room', () => {
    assert.equal(readRoomMessage(groupchat(`${OTHER_ROOM}/slack`, 'hello'), OWN_NICKS)?.nick, 'slack');
  });

  it('skips history replayed on join', () => {
    const delay = xml('delay', { xmlns: 'urn:xmpp:delay', stamp: '2026-12-01T00:00:00Z' });
    assert.equal(readRoomMessage(groupchat(`${ROOM}/alice`, 'old', delay), OWN_NICKS), null);
  });

  it('skips rooms the bridge is not in, and the room subject', () => {
    assert.equal(readRoomMessage(groupchat('stray@conference.example.org/alice', 'hi'), OWN_NICKS), null);
    assert.equal(readRoomMessage(groupchat(ROOM, 'subject'), OWN_NICKS), null);
  });
});
