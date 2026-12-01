import assert from 'node:assert';
import { describe, it } from 'node:test';
import { xml } from '@xmpp/client';
import { escapeForSlack, formatForXmpp, readRoomMessage, shouldRelaySlackMessage } from '../../bridge/relay.js';

const CHANNEL = 'C0BRIDGE';
const ROOM = 'bridge@conference.example.org';

const groupchat = (from: string, body: string, ...extra: ReturnType<typeof xml>[]) =>
  xml('message', { from, type: 'groupchat' }, xml('body', {}, body), ...extra);

describe('shouldRelaySlackMessage', () => {
  it('relays a person posting in the bridged channel', () => {
    assert.equal(shouldRelaySlackMessage({ channel: CHANNEL, user: 'U1', text: 'hi' }, CHANNEL), true);
  });

  it('skips other channels', () => {
    assert.equal(shouldRelaySlackMessage({ channel: 'C0OTHER', user: 'U1', text: 'hi' }, CHANNEL), false);
  });

  it('skips bot posts, so the bridge never relays its own messages back', () => {
    assert.equal(shouldRelaySlackMessage({ channel: CHANNEL, bot_id: 'B1', text: 'hi' }, CHANNEL), false);
  });

  it('skips edits and deletes', () => {
    assert.equal(
      shouldRelaySlackMessage({ channel: CHANNEL, user: 'U1', text: 'hi', subtype: 'message_changed' }, CHANNEL),
      false,
    );
  });

  it('relays thread replies sent to the channel', () => {
    assert.equal(
      shouldRelaySlackMessage({ channel: CHANNEL, user: 'U1', text: 'hi', subtype: 'thread_broadcast' }, CHANNEL),
      true,
    );
  });
});

describe('text conversion', () => {
  it('prefixes the Slack sender and decodes Slack entities', () => {
    assert.equal(formatForXmpp('Zach', 'a &lt; b &amp;&amp; c &gt; d'), '<Zach> a < b && c > d');
  });

  it('escapes XMPP text for Slack', () => {
    assert.equal(escapeForSlack('a < b & c > d'), 'a &lt; b &amp; c &gt; d');
  });
});

describe('readRoomMessage', () => {
  it('reads a live message from another occupant', () => {
    assert.deepEqual(readRoomMessage(groupchat(`${ROOM}/alice`, 'hello'), ROOM, 'slack'), {
      nick: 'alice',
      body: 'hello',
    });
  });

  it('skips the echo of its own message', () => {
    assert.equal(readRoomMessage(groupchat(`${ROOM}/slack`, 'hello'), ROOM, 'slack'), null);
  });

  it('skips history replayed on join', () => {
    const delay = xml('delay', { xmlns: 'urn:xmpp:delay', stamp: '2026-12-01T00:00:00Z' });
    assert.equal(readRoomMessage(groupchat(`${ROOM}/alice`, 'old', delay), ROOM, 'slack'), null);
  });

  it('skips other rooms and the room subject', () => {
    assert.equal(readRoomMessage(groupchat('other@conference.example.org/alice', 'hi'), ROOM, 'slack'), null);
    assert.equal(readRoomMessage(groupchat(ROOM, 'subject'), ROOM, 'slack'), null);
  });
});
