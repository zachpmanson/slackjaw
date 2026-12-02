import assert from 'node:assert';
import { describe, it } from 'node:test';
import { xml } from '@xmpp/component';
import {
  CORRECTIONS,
  correctionOf,
  MODERATION,
  occupantKey,
  RETRACTION_FALLBACK,
  RETRACTIONS,
  readRoomRetraction,
  retractionOf,
} from '../../bridge/edits.js';
import { groupchatMessage } from '../../bridge/muc-stanzas.js';
import { readRoomMessage } from '../../bridge/relay.js';

const ROOM = 'edits@muc.slack.test';
const OWN_NICKS = new Map([[ROOM, new Set(['slack', 'Alice'])]]);

const SIDS = 'urn:xmpp:sid:0';
const OCCUPANT_IDS = 'urn:xmpp:occupant-id:0';
type Child = ReturnType<typeof xml>;

const occupantRetraction = (...extra: Child[]) =>
  xml(
    'message',
    { to: 'slack@user.slack.test/slackjaw', from: `${ROOM}/Owner`, type: 'groupchat', id: 'h3' },
    xml('stanza-id', { by: ROOM, id: '1796134175373733', xmlns: SIDS }),
    xml('retract', { xmlns: RETRACTIONS, id: 'h1' }),
    xml('fallback', { xmlns: 'urn:xmpp:fallback:0', for: RETRACTIONS }),
    xml('store', { xmlns: 'urn:xmpp:hints' }),
    xml('occupant-id', { id: 'occ-owner', xmlns: OCCUPANT_IDS }),
    xml('body', {}, RETRACTION_FALLBACK),
    ...extra,
  );

const OCCUPANT_RETRACTION = occupantRetraction();

const moderation = (by: string) =>
  xml(
    'message',
    { to: 'slack@user.slack.test/slackjaw', from: ROOM, type: 'groupchat' },
    xml(
      'apply-to',
      { id: '1796134174156642', xmlns: 'urn:xmpp:fasten:0' },
      xml(
        'moderated',
        { by, xmlns: 'urn:xmpp:message-moderate:0' },
        xml('retract', { xmlns: 'urn:xmpp:message-retract:0' }),
        xml('reason', {}, 'spam'),
      ),
    ),
    xml(
      'retract',
      { id: '1796134174156642', xmlns: RETRACTIONS },
      xml('reason', { xmlns: MODERATION }, 'spam'),
      xml('moderated', { by, xmlns: MODERATION }),
    ),
    xml('occupant-id', { id: 'occ-owner', xmlns: OCCUPANT_IDS }),
  );

describe('correctionOf', () => {
  it('points at the original message ID, as XEP-0308 wants', () => {
    const replace = correctionOf('m1');
    assert.equal(replace.name, 'replace');
    assert.equal(replace.attrs.xmlns, CORRECTIONS);
    assert.equal(replace.attrs.id, 'm1');
  });
});

describe('retractionOf', () => {
  it('retracts by the room’s stanza ID, marks the body a fallback and asks to be archived', () => {
    const message = groupchatMessage('alice@user.slack.test/slackjaw', ROOM, RETRACTION_FALLBACK, [], 'r1', [
      ...retractionOf('1796134174156642'),
    ]);
    assert.equal(message.getChild('retract', RETRACTIONS)?.attrs.id, '1796134174156642');
    assert.equal(message.getChild('fallback', 'urn:xmpp:fallback:0')?.attrs.for, RETRACTIONS);
    assert.ok(message.getChild('store', 'urn:xmpp:hints'));
  });
});

describe('readRoomRetraction', () => {
  it('reads an occupant retracting their own message', () => {
    assert.deepEqual(readRoomRetraction(OCCUPANT_RETRACTION, OWN_NICKS), {
      room: ROOM,
      nick: 'Owner',
      occupantId: 'occ-owner',
      id: 'h1',
      moderated: false,
    });
  });

  it('reads a moderator retraction as ejabberd sends it, from the room itself', () => {
    assert.deepEqual(readRoomRetraction(moderation(`${ROOM}/Owner`), OWN_NICKS), {
      room: ROOM,
      nick: 'Owner',
      occupantId: 'occ-owner',
      id: '1796134174156642',
      moderated: true,
    });
  });

  it('ignores retractions by the bridge and its puppets', () => {
    const own = xml(
      'message',
      { from: `${ROOM}/Alice`, type: 'groupchat' },
      xml('retract', { xmlns: RETRACTIONS, id: 's1' }),
    );
    assert.equal(readRoomRetraction(own, OWN_NICKS), null);
    assert.equal(readRoomRetraction(moderation(`${ROOM}/slack`), OWN_NICKS), null);
  });

  it('ignores a room-sent retraction that no moderator made, and rooms it is not in', () => {
    const unsigned = xml(
      'message',
      { from: ROOM, type: 'groupchat' },
      xml('retract', { xmlns: RETRACTIONS, id: 's1' }),
    );
    assert.equal(readRoomRetraction(unsigned, OWN_NICKS), null);
    assert.equal(readRoomRetraction(moderation('other@muc.slack.test/Owner'), OWN_NICKS), null);
    assert.equal(readRoomRetraction(OCCUPANT_RETRACTION, new Map()), null);
  });

  it('ignores retractions replayed as room history', () => {
    const replayed = occupantRetraction(xml('delay', { xmlns: 'urn:xmpp:delay', stamp: '2026-12-01T00:00:00Z' }));
    assert.equal(readRoomRetraction(replayed, OWN_NICKS), null);
  });
});

describe('readRoomMessage with edits', () => {
  it('never relays a retraction’s fallback body as a message', () => {
    assert.equal(readRoomMessage(OCCUPANT_RETRACTION, OWN_NICKS), null);
  });

  it('reads the message ID, occupant ID and the message a correction replaces', () => {
    const correction = xml(
      'message',
      { from: `${ROOM}/Owner`, type: 'groupchat', id: 'h2' },
      xml('stanza-id', { by: ROOM, id: 's2', xmlns: SIDS }),
      xml('replace', { xmlns: CORRECTIONS, id: 'h1' }),
      xml('origin-id', { xmlns: SIDS, id: 'h2' }),
      xml('occupant-id', { id: 'occ-owner', xmlns: OCCUPANT_IDS }),
      xml('body', {}, 'human corrected'),
    );
    assert.deepEqual(readRoomMessage(correction, OWN_NICKS), {
      room: ROOM,
      nick: 'Owner',
      body: 'human corrected',
      mentions: [],
      stanzaId: 's2',
      originId: 'h2',
      occupantId: 'occ-owner',
      replaces: 'h1',
    });
  });
});

describe('readRoomMessage IDs', () => {
  it('reads both the message’s own id and its <origin-id> when they differ', () => {
    const message = xml(
      'message',
      { from: `${ROOM}/Owner`, type: 'groupchat', id: 'client-id' },
      xml('stanza-id', { by: ROOM, id: 's3', xmlns: SIDS }),
      xml('origin-id', { xmlns: SIDS, id: 'origin-id' }),
      xml('body', {}, 'hi'),
    );
    const read = readRoomMessage(message, OWN_NICKS);
    assert.equal(read?.stanzaId, 's3');
    assert.equal(read?.originId, 'origin-id');
    assert.equal(read?.messageId, 'client-id');
  });

  it('reads an <origin-id> without an id, and an id without an <origin-id>', () => {
    const originOnly = xml(
      'message',
      { from: `${ROOM}/Owner`, type: 'groupchat' },
      xml('origin-id', { xmlns: SIDS, id: 'o1' }),
      xml('body', {}, 'hi'),
    );
    const idOnly = xml('message', { from: `${ROOM}/Owner`, type: 'groupchat', id: 'i1' }, xml('body', {}, 'hi'));
    assert.equal(readRoomMessage(originOnly, OWN_NICKS)?.originId, 'o1');
    assert.equal(readRoomMessage(originOnly, OWN_NICKS)?.messageId, undefined);
    assert.equal(readRoomMessage(idOnly, OWN_NICKS)?.messageId, 'i1');
    assert.equal(readRoomMessage(idOnly, OWN_NICKS)?.originId, undefined);
  });
});

describe('occupantKey', () => {
  it('ties a sender to their nick and, when known, their occupant ID or real address', () => {
    assert.equal(occupantKey('ann', 'occ-1', 'ann@example.org/phone'), 'ann occupant occ-1');
    assert.equal(occupantKey('ann', undefined, 'Ann@Example.org/phone'), 'ann jid ann@example.org');
    assert.equal(occupantKey('ann'), 'ann');
    assert.notEqual(occupantKey('ann', 'occ-1'), occupantKey('ann', 'occ-2'));
  });
});
