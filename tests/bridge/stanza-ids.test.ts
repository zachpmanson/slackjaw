import assert from 'node:assert';
import { describe, it } from 'node:test';
import { xml } from '@xmpp/component';
import { groupchatMessage } from '../../bridge/muc-stanzas.js';
import { readReflection, readStanzaId, STANZA_IDS } from '../../bridge/stanza-ids.js';

const ROOM = 'general@muc.example.org';
const PUPPET = 'zach@user.example.org/slackjaw';
const stanzaId = (by: string, id: string) => xml('stanza-id', { xmlns: STANZA_IDS, by, id });
const originId = (id: string) => xml('origin-id', { xmlns: STANZA_IDS, id });

describe('groupchatMessage', () => {
  it('carries its ID as the message ID and the origin ID', () => {
    const message = groupchatMessage(PUPPET, ROOM, 'hi', [], 'abc');
    assert.equal(message.attrs.id, 'abc');
    assert.equal(message.getChild('origin-id', STANZA_IDS)?.attrs.id, 'abc');
  });

  it('carries a delay marker when given one', () => {
    const marker = xml('delay', { xmlns: 'urn:xmpp:delay', stamp: '2026-12-01T10:00:00.000Z' });
    const message = groupchatMessage(PUPPET, ROOM, 'hi', [], 'abc', [marker]);
    assert.equal(message.getChild('delay', 'urn:xmpp:delay')?.attrs.stamp, '2026-12-01T10:00:00.000Z');
  });

  it('has no ID unless given one', () => {
    const message = groupchatMessage(PUPPET, ROOM, 'hi');
    assert.equal(message.attrs.id, undefined);
    assert.equal(message.getChild('origin-id', STANZA_IDS), undefined);
  });
});

describe('readStanzaId', () => {
  it('reads only the ID the room gave the message', () => {
    const message = xml(
      'message',
      { from: `${ROOM}/alice` },
      stanzaId('alice@example.org', 'from-her-server'),
      stanzaId('General@muc.example.org', 'from-the-room'),
    );
    assert.equal(readStanzaId(message, ROOM), 'from-the-room');
  });

  it('finds nothing in a room without archiving', () => {
    assert.equal(readStanzaId(xml('message', { from: `${ROOM}/alice` }), ROOM), undefined);
  });
});

describe('readReflection', () => {
  it('matches the room copy of a sent message by its origin ID', () => {
    const reflected = xml(
      'message',
      { from: `${ROOM}/Zach`, to: PUPPET, type: 'groupchat', id: 'rewritten' },
      stanzaId(ROOM, '1796128830730428'),
      originId('abc'),
      xml('body', {}, 'hi'),
    );
    assert.deepEqual(readReflection(reflected), {
      messageId: 'abc',
      room: ROOM,
      to: PUPPET,
      stanzaId: '1796128830730428',
    });
  });

  it('falls back to the message ID', () => {
    const reflected = xml('message', { from: `${ROOM}/Zach`, to: PUPPET, type: 'groupchat', id: 'abc' });
    assert.equal(readReflection(reflected)?.messageId, 'abc');
    assert.equal(readReflection(reflected)?.stanzaId, undefined);
  });

  it('reports a message the room refused', () => {
    const refused = xml(
      'message',
      { from: ROOM, to: PUPPET, type: 'error', id: 'abc' },
      xml(
        'error',
        { type: 'cancel' },
        xml('text', { xmlns: 'urn:ietf:params:xml:ns:xmpp-stanzas' }, 'Conference room does not exist'),
        xml('item-not-found', { xmlns: 'urn:ietf:params:xml:ns:xmpp-stanzas' }),
      ),
    );
    assert.deepEqual(readReflection(refused), { messageId: 'abc', room: ROOM, to: PUPPET, error: 'item-not-found' });
  });

  it('ignores other stanzas and messages without an ID', () => {
    assert.equal(readReflection(xml('presence', { from: `${ROOM}/Zach`, id: 'abc' })), null);
    assert.equal(readReflection(xml('message', { from: `${ROOM}/Zach`, type: 'chat', id: 'abc' })), null);
    assert.equal(readReflection(xml('message', { from: `${ROOM}/Zach`, type: 'groupchat' })), null);
  });
});
