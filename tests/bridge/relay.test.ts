import assert from 'node:assert';
import { describe, it } from 'node:test';
import { xml } from '@xmpp/client';
import { escapeForSlack, formatForXmpp, readRoomMessage, shouldRelaySlackMessage } from '../../bridge/relay.js';

const CHANNEL = 'C0BRIDGE';
const ROOM = 'bridge@conference.example.org';
const OTHER_ROOM = 'other@conference.example.org';
const OWN_NICKS = new Map([
  [ROOM, 'slack'],
  [OTHER_ROOM, 'slack_'],
]);

const groupchat = (from: string, body: string, ...extra: ReturnType<typeof xml>[]) =>
  xml('message', { from, type: 'groupchat' }, xml('body', {}, body), ...extra);

describe('shouldRelaySlackMessage', () => {
  it('relays a person posting', () => {
    assert.equal(shouldRelaySlackMessage({ channel: CHANNEL, user: 'U1', text: 'hi' }), true);
  });

  it('skips bot posts, so the bridge never relays its own messages back', () => {
    assert.equal(shouldRelaySlackMessage({ channel: CHANNEL, bot_id: 'B1', text: 'hi' }), false);
  });

  it('skips edits and deletes', () => {
    assert.equal(
      shouldRelaySlackMessage({ channel: CHANNEL, user: 'U1', text: 'hi', subtype: 'message_changed' }),
      false,
    );
  });

  it('relays thread replies sent to the channel', () => {
    assert.equal(
      shouldRelaySlackMessage({ channel: CHANNEL, user: 'U1', text: 'hi', subtype: 'thread_broadcast' }),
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
  it('reads a live message from another occupant, with its room', () => {
    assert.deepEqual(readRoomMessage(groupchat(`${ROOM}/alice`, 'hello'), OWN_NICKS), {
      room: ROOM,
      nick: 'alice',
      body: 'hello',
    });
  });

  it('skips the echo of its own message, using the nick it holds in that room', () => {
    assert.equal(readRoomMessage(groupchat(`${ROOM}/slack`, 'hello'), OWN_NICKS), null);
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
