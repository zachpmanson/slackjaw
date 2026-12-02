import assert from 'node:assert';
import { describe, it } from 'node:test';
import { occupantKey, type RoomRetraction } from '../../bridge/edits.js';
import { emptyMessageIdState, MessageIds, type RelayedMessage } from '../../bridge/message-ids.js';
import { relayRetractionsToSlack } from '../../bridge/retractions-to-slack.js';

const ROOM = 'general@muc.example.org';
const silent = { info: () => {}, warn: () => {}, error: () => {} };

const FROM_ANN: RelayedMessage = {
  room: ROOM,
  stanzaId: 's1',
  originId: 'm1',
  sender: occupantKey('ann', 'occ-ann'),
  channel: 'C1',
  ts: '1.1',
};
const FROM_SLACK: RelayedMessage = { room: ROOM, stanzaId: 's2', originId: 'puppet-2', channel: 'C1', ts: '2.2' };

const setUp = async (deleteError?: unknown) => {
  const ids = new MessageIds(emptyMessageIdState(), async () => {});
  await ids.record(FROM_ANN);
  await ids.record(FROM_SLACK);
  const deleted: string[] = [];
  const deletedFiles: string[] = [];
  const relay = relayRetractionsToSlack({
    bridges: { channelFor: (room) => (room === ROOM ? 'C1' : undefined) },
    messageIds: ids,
    senderOf: (_room, nick, occupantId) => occupantKey(nick, occupantId),
    deleteMessage: async (channel, ts) => {
      if (deleteError) {
        throw deleteError;
      }
      deleted.push(`${channel} ${ts}`);
    },
    deleteFile: async (file) => {
      deletedFiles.push(file);
    },
    logger: silent,
  });
  return { deleted, deletedFiles, relay, ids };
};

const byAnn = (id: string): RoomRetraction => ({
  room: ROOM,
  nick: 'ann',
  occupantId: 'occ-ann',
  id,
  moderated: false,
});

describe('relayRetractionsToSlack', () => {
  it('deletes a file’s Slack message and the file when its sender retracts it', async () => {
    const { deleted, deletedFiles, relay, ids } = await setUp();
    await ids.record({ ...FROM_ANN, stanzaId: 's6', originId: 'm6', ts: '6.1', fileId: 'F6' });
    await relay(byAnn('m6'));
    assert.deepEqual(deleted, ['C1 6.1']);
    assert.deepEqual(deletedFiles, ['F6']);
  });

  it('deletes no file for a text message', async () => {
    const { deletedFiles, relay } = await setUp();
    await relay(byAnn('s1'));
    assert.deepEqual(deletedFiles, []);
  });

  it('deletes the Slack post when its sender retracts it by stanza ID or by their own message ID', async () => {
    for (const id of ['s1', 'm1']) {
      const { deleted, relay } = await setUp();
      await relay(byAnn(id));
      assert.deepEqual(deleted, ['C1 1.1']);
    }
  });

  it('deletes every part of a message Slack got in several posts', async () => {
    const { deleted, relay, ids } = await setUp();
    await ids.record({ ...FROM_ANN, stanzaId: 's5', originId: 'm5', ts: '5.1', laterPartsTs: ['5.2', '5.3'] });
    await relay(byAnn('m5'));
    assert.deepEqual(deleted, ['C1 5.1', 'C1 5.2', 'C1 5.3']);
  });

  it('keeps the post when someone else retracts it', async () => {
    const { deleted, relay } = await setUp();
    await relay({ ...byAnn('m1'), occupantId: 'occ-impostor' });
    await relay({ ...byAnn('m1'), nick: 'bob', occupantId: undefined });
    assert.deepEqual(deleted, []);
  });

  it('deletes the bridge’s post when a moderator retracts it', async () => {
    const { deleted, relay } = await setUp();
    await relay({ room: ROOM, nick: 'mod', id: 's1', moderated: true });
    assert.deepEqual(deleted, ['C1 1.1']);
  });

  it('only accepts a moderator retraction by stanza ID', async () => {
    const { deleted, relay } = await setUp();
    await relay({ room: ROOM, nick: 'mod', id: 'm1', moderated: true });
    assert.deepEqual(deleted, []);
  });

  it('leaves a message that came from Slack alone, since the bot cannot delete it', async () => {
    const { deleted, relay } = await setUp();
    await relay({ room: ROOM, nick: 'mod', id: 's2', moderated: true });
    await relay({ ...byAnn('s2') });
    assert.deepEqual(deleted, []);
  });

  it('skips a retraction of a message it never relayed, or in a room without a bridge', async () => {
    const { deleted, relay } = await setUp();
    await relay(byAnn('unknown'));
    await relay({ ...byAnn('s1'), room: 'other@muc.example.org' });
    assert.deepEqual(deleted, []);
  });

  it('shrugs off a Slack post that is already gone, but reports other failures', async () => {
    const gone = await setUp({ data: { error: 'message_not_found' } });
    await gone.relay(byAnn('s1'));
    const broken = await setUp({ data: { error: 'ratelimited' } });
    await assert.rejects(broken.relay(byAnn('s1')));
  });
});
