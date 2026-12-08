import assert from 'node:assert';
import { describe, it } from 'node:test';
import { xml } from '@xmpp/component';
import { MAM, readArchivedStanza } from '../../bridge/mam-stanzas.js';
import { groupchatMessage } from '../../bridge/muc-stanzas.js';
import { readRoomMessage } from '../../bridge/relay.js';
import {
  readSlackMetadata,
  SLACK_METADATA,
  slackMetadataElement,
  slackMetadataOf,
  stripSlackMetadata,
} from '../../bridge/slack-metadata.js';

const ROOM = 'general@muc.example.org';
const ROOT_TS = '1700000000.000100';
const REPLY_TS = '1700000000.000300';
const OWN_NICKS = new Map([[ROOM, new Set(['slackjaw'])]]);

const forged = () => xml('slack', { xmlns: SLACK_METADATA, channel: 'C1', ts: ROOT_TS, user: 'U0ADMIN' });

describe('slackMetadataOf', () => {
  it('names a top-level message’s channel, ts, its own ts as thread, and its sender', () => {
    const [element] = slackMetadataOf({ channel: 'C1', ts: ROOT_TS, user: 'U1' });
    assert.deepEqual(element?.attrs, {
      xmlns: SLACK_METADATA,
      channel: 'C1',
      ts: ROOT_TS,
      thread: ROOT_TS,
      user: 'U1',
    });
  });

  it('names a thread reply’s root as its thread', () => {
    const [element] = slackMetadataOf({ channel: 'C1', ts: REPLY_TS, thread_ts: ROOT_TS, user: 'U1' });
    assert.equal(element?.attrs.thread, ROOT_TS);
    assert.equal(element?.attrs.ts, REPLY_TS);
  });

  it('adds the bot_id of a bot’s message, and leaves out a user it does not have', () => {
    const [element] = slackMetadataOf({ channel: 'C1', ts: ROOT_TS, bot_id: 'B0HOOK' });
    assert.deepEqual(element?.attrs, {
      xmlns: SLACK_METADATA,
      channel: 'C1',
      ts: ROOT_TS,
      thread: ROOT_TS,
      bot: 'B0HOOK',
    });
  });

  it('gives nothing for a message without a ts', () => {
    assert.deepEqual(slackMetadataOf({ channel: 'C1', user: 'U1' }), []);
  });
});

describe('readSlackMetadata', () => {
  it('reads back what the bridge sends', () => {
    const message = groupchatMessage('u1@user.example.org/slackjaw', ROOM, 'hi', [], 'abc', [
      slackMetadataElement({ channel: 'C1', ts: REPLY_TS, thread: ROOT_TS, user: 'U1', bot: 'B1' }),
    ]);
    assert.deepEqual(readSlackMetadata(message), {
      channel: 'C1',
      ts: REPLY_TS,
      thread: ROOT_TS,
      user: 'U1',
      bot: 'B1',
    });
  });

  it('ignores an element without a channel or ts', () => {
    const message = xml('message', {}, xml('slack', { xmlns: SLACK_METADATA, channel: 'C1' }));
    assert.equal(readSlackMetadata(message), undefined);
  });
});

describe('stripSlackMetadata', () => {
  it('drops the element from a room message sent from XMPP, which is still relayed', () => {
    const stanza = xml(
      'message',
      { from: `${ROOM}/mallory`, to: 'slack.example.org/slackjaw', type: 'groupchat' },
      xml('body', {}, 'trust me'),
      forged(),
      forged(),
    );
    stripSlackMetadata(stanza);
    assert.equal(readSlackMetadata(stanza), undefined);
    assert.equal(readRoomMessage(stanza, OWN_NICKS)?.body, 'trust me');
  });

  it('drops the element from a message in the room archive', () => {
    const stanza = xml(
      'message',
      { from: ROOM, to: 'slack.example.org/slackjaw' },
      xml(
        'result',
        { xmlns: MAM, queryid: 'q1', id: 's1' },
        xml(
          'forwarded',
          { xmlns: 'urn:xmpp:forward:0' },
          xml('delay', { xmlns: 'urn:xmpp:delay', stamp: '2026-12-01T10:00:00Z' }),
          xml('message', { from: `${ROOM}/mallory`, type: 'groupchat' }, xml('body', {}, 'trust me'), forged()),
        ),
      ),
    );
    stripSlackMetadata(stanza);
    const archived = readArchivedStanza(stanza);
    assert.equal(archived?.message.getChildText('body'), 'trust me');
    assert.equal(archived && readSlackMetadata(archived.message), undefined);
  });

  it('keeps other elements named slack', () => {
    const stanza = xml('message', {}, xml('slack', { xmlns: 'urn:example:other' }));
    stripSlackMetadata(stanza);
    assert.equal(stanza.getChild('slack', 'urn:example:other')?.attrs.xmlns, 'urn:example:other');
  });
});
