import assert from 'node:assert';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import {
  createMessageIdWriter,
  emptyMessageIdState,
  loadMessageIds,
  type MessageIdState,
  MessageIds,
  slackAuthorOf,
} from '../../bridge/message-ids.js';

const ROOM = 'general@muc.example.org';
const OTHER_ROOM = 'random@muc.example.org';
const tempFile = async () => join(await mkdtemp(join(tmpdir(), 'slackjaw-')), 'message-ids.json');
const noSave = async () => {};

const message = (n: number, room = ROOM, channel = 'C1') => ({
  room,
  channel,
  ts: `1700000000.${String(n).padStart(6, '0')}`,
  stanzaId: `${room}-${n}`,
});

describe('MessageIds', () => {
  it('finds a relayed message from either side', async () => {
    const ids = new MessageIds(emptyMessageIdState(), noSave);
    await ids.record({ room: ROOM, stanzaId: 'abc', channel: 'C1', ts: '1700000000.000100' });
    assert.equal(ids.bySlack('C1', '1700000000.000100')?.stanzaId, 'abc');
    assert.deepEqual(ids.byStanzaId(ROOM, 'abc'), {
      room: ROOM,
      stanzaId: 'abc',
      channel: 'C1',
      ts: '1700000000.000100',
    });
  });

  it('finds nothing for messages it never relayed', () => {
    const ids = new MessageIds(emptyMessageIdState(), noSave);
    assert.equal(ids.bySlack('C1', '1700000000.000100'), undefined);
    assert.equal(ids.byStanzaId(ROOM, 'abc'), undefined);
    assert.equal(ids.latestIn(ROOM), undefined);
  });

  it('keeps the thread a Slack message belongs to', async () => {
    const ids = new MessageIds(emptyMessageIdState(), noSave);
    await ids.record({ ...message(2), threadTs: message(1).ts });
    assert.equal(ids.byStanzaId(ROOM, message(2).stanzaId)?.threadTs, message(1).ts);
  });

  it('keeps stanza IDs apart by room', async () => {
    const ids = new MessageIds(emptyMessageIdState(), noSave);
    await ids.record({ room: ROOM, stanzaId: 'same', channel: 'C1', ts: '1.1' });
    await ids.record({ room: OTHER_ROOM, stanzaId: 'same', channel: 'C2', ts: '2.2' });
    assert.equal(ids.byStanzaId(ROOM, 'same')?.channel, 'C1');
    assert.equal(ids.byStanzaId(OTHER_ROOM, 'same')?.channel, 'C2');
  });

  it('gives the latest message relayed in each room', async () => {
    const ids = new MessageIds(emptyMessageIdState(), noSave);
    await ids.record(message(1));
    await ids.record(message(2));
    await ids.record(message(3, OTHER_ROOM, 'C2'));
    assert.deepEqual(ids.latestIn(ROOM), message(2));
    assert.deepEqual(ids.latestIn(OTHER_ROOM), message(3, OTHER_ROOM, 'C2'));
  });

  it('forgets the oldest messages of a room past its cap, and only that room', async () => {
    const state = emptyMessageIdState();
    const ids = new MessageIds(state, noSave, 3);
    await ids.record(message(0, OTHER_ROOM, 'C2'));
    for (let n = 1; n <= 5; n++) {
      await ids.record(message(n));
    }
    assert.deepEqual(
      state.rooms[ROOM].map(({ stanzaId }) => stanzaId),
      [3, 4, 5].map((n) => message(n).stanzaId),
    );
    assert.equal(ids.bySlack('C1', message(2).ts), undefined);
    assert.equal(ids.byStanzaId(ROOM, message(2).stanzaId), undefined);
    assert.equal(ids.bySlack('C1', message(3).ts)?.stanzaId, message(3).stanzaId);
    assert.equal(ids.byStanzaId(OTHER_ROOM, message(0, OTHER_ROOM).stanzaId)?.channel, 'C2');
  });

  it('replaces the earlier pair when the same message is recorded again', async () => {
    const state = emptyMessageIdState();
    const ids = new MessageIds(state, noSave);
    await ids.record({ room: ROOM, stanzaId: 'old', channel: 'C1', ts: '1.1' });
    await ids.record({ room: ROOM, stanzaId: 'new', channel: 'C1', ts: '1.1' });
    assert.equal(ids.bySlack('C1', '1.1')?.stanzaId, 'new');
    assert.equal(ids.byStanzaId(ROOM, 'old'), undefined);
    assert.deepEqual(state.rooms[ROOM], [{ stanzaId: 'new', channel: 'C1', ts: '1.1' }]);
  });

  it('finds a message split across several Slack posts from any of them', async () => {
    const ids = new MessageIds(emptyMessageIdState(), noSave);
    await ids.record({ ...message(1), laterPartsTs: [message(2).ts, message(3).ts] });
    for (const n of [1, 2, 3]) {
      assert.equal(ids.bySlack('C1', message(n).ts)?.stanzaId, message(1).stanzaId);
    }
    assert.equal(ids.byStanzaId(ROOM, message(1).stanzaId)?.ts, message(1).ts);
  });

  it('forgets every part of a split message together', async () => {
    const ids = new MessageIds(emptyMessageIdState(), noSave, 1);
    await ids.record({ ...message(1), laterPartsTs: [message(2).ts] });
    await ids.record(message(3));
    assert.equal(ids.bySlack('C1', message(1).ts), undefined);
    assert.equal(ids.bySlack('C1', message(2).ts), undefined);
  });

  it('finds a message by the ID its sender gave it, kept apart by room', async () => {
    const ids = new MessageIds(emptyMessageIdState(), noSave);
    await ids.record({ ...message(1), originId: 'm1', sender: 'ann occupant a' });
    await ids.record({ ...message(2, OTHER_ROOM, 'C2'), originId: 'm1' });
    assert.equal(ids.byXmppId(ROOM, 'm1')?.sender, 'ann occupant a');
    assert.equal(ids.byXmppId(OTHER_ROOM, 'm1')?.channel, 'C2');
    assert.equal(ids.byXmppId(ROOM, 'm2'), undefined);
  });

  it('forgets a message’s sender ID once its pair is replaced or capped', async () => {
    const ids = new MessageIds(emptyMessageIdState(), noSave, 1);
    await ids.record({ ...message(1), originId: 'm1' });
    await ids.record({ ...message(2), originId: 'm2' });
    assert.equal(ids.byXmppId(ROOM, 'm1'), undefined);
    await ids.record({ ...message(2), stanzaId: 'again', originId: 'm3' });
    assert.equal(ids.byXmppId(ROOM, 'm2'), undefined);
    assert.equal(ids.byXmppId(ROOM, 'm3')?.stanzaId, 'again');
  });

  it('finds a message from XMPP by its room ID, its <origin-id> or its own id', async () => {
    const ids = new MessageIds(emptyMessageIdState(), noSave);
    await ids.record({ ...message(1), originId: 'origin', messageId: 'own', sender: 'ann' });
    for (const id of [message(1).stanzaId, 'origin', 'own']) {
      assert.equal(ids.byXmppId(ROOM, id)?.ts, message(1).ts);
    }
    assert.equal(ids.byXmppId(OTHER_ROOM, 'own'), undefined);
    assert.equal(ids.byStanzaId(ROOM, 'own'), undefined);
  });

  it('forgets both sender IDs together, and replaces a message recorded again under either', async () => {
    const state = emptyMessageIdState();
    const ids = new MessageIds(state, noSave, 1);
    await ids.record({ ...message(1), originId: 'o1', messageId: 'i1' });
    await ids.record({ ...message(2), originId: 'o2', messageId: 'i2' });
    assert.equal(ids.byXmppId(ROOM, 'o1'), undefined);
    assert.equal(ids.byXmppId(ROOM, 'i1'), undefined);
    await ids.record({ ...message(3), messageId: 'i2' });
    assert.equal(ids.byXmppId(ROOM, 'o2'), undefined);
    assert.deepEqual(
      state.rooms[ROOM].map(({ ts }) => ts),
      [message(3).ts],
    );
  });

  it('reads a file saved before messages kept their own id, finding them by the one ID it kept', async () => {
    const path = await tempFile();
    const entry = { stanzaId: 's1', originId: 'kept', sender: 'ann', channel: 'C1', ts: '1.1' };
    await writeFile(path, JSON.stringify({ version: 1, rooms: { [ROOM]: [entry] } }));
    const ids = new MessageIds(await loadMessageIds(path), createMessageIdWriter(path));
    assert.equal(ids.byXmppId(ROOM, 'kept')?.ts, '1.1');
    assert.equal(ids.byXmppId(ROOM, 's1')?.ts, '1.1');
  });

  it('finds recently relayed messages after a restart', async () => {
    const path = await tempFile();
    const before = new MessageIds(await loadMessageIds(path), createMessageIdWriter(path));
    await before.record(message(1));
    await before.record({ ...message(2), threadTs: message(1).ts });
    await before.record({
      ...message(3),
      laterPartsTs: [message(4).ts],
      originId: 'm3',
      messageId: 'own3',
      sender: 'ann',
    });
    const after = new MessageIds(await loadMessageIds(path), createMessageIdWriter(path));
    assert.equal(after.byXmppId(ROOM, 'm3')?.sender, 'ann');
    assert.equal(after.byXmppId(ROOM, 'own3')?.sender, 'ann');
    assert.equal(after.bySlack('C1', message(2).ts)?.stanzaId, message(2).stanzaId);
    assert.deepEqual(after.byStanzaId(ROOM, message(1).stanzaId), message(1));
    assert.deepEqual(after.latestIn(ROOM), {
      ...message(3),
      laterPartsTs: [message(4).ts],
      originId: 'm3',
      messageId: 'own3',
      sender: 'ann',
    });
    assert.equal(after.bySlack('C1', message(4).ts)?.stanzaId, message(3).stanzaId);
  });

  it('lists the threads with a message relayed since a time, most recently active first', async () => {
    const ids = new MessageIds(emptyMessageIdState(), noSave);
    const root = (n: number) => message(n).ts;
    await ids.record({ ...message(11), threadTs: root(1) });
    await ids.record({ ...message(12), threadTs: root(2) });
    await ids.record({ ...message(13), threadTs: root(1) });
    await ids.record({ ...message(14, ROOM, 'C2'), threadTs: root(4) });
    await ids.record({ ...message(15, OTHER_ROOM), threadTs: root(5) });
    await ids.record({ ...message(5), threadTs: root(3) });
    await ids.record(message(16));
    assert.deepEqual(ids.activeThreads(ROOM, 'C1', message(10).ts), [root(1), root(2)]);
    assert.deepEqual(ids.activeThreads(ROOM, 'C1', message(12).ts), [root(1)]);
  });

  it('lists the relayed messages of a thread, its root included', async () => {
    const ids = new MessageIds(emptyMessageIdState(), noSave);
    await ids.record(message(1));
    await ids.record({ ...message(2), threadTs: message(1).ts });
    await ids.record({ ...message(3), threadTs: message(9).ts });
    await ids.record({ ...message(4, OTHER_ROOM), threadTs: message(1).ts });
    assert.deepEqual(
      ids.inThread(ROOM, 'C1', message(1).ts).map((relayed) => relayed.stanzaId),
      [message(1).stanzaId, message(2).stanzaId],
    );
  });

  it('forgets a Slack message, by any of its parts', async () => {
    const saved: MessageIdState[] = [];
    const ids = new MessageIds(emptyMessageIdState(), async (state) => {
      saved.push(state);
    });
    await ids.record({ ...message(1), laterPartsTs: [message(2).ts], sender: 'ann' });
    await ids.forgetSlack('C1', message(2).ts);
    assert.equal(ids.bySlack('C1', message(1).ts), undefined);
    assert.equal(ids.byStanzaId(ROOM, message(1).stanzaId), undefined);
    assert.deepEqual(saved.at(-1)?.rooms[ROOM], []);
    await ids.forgetSlack('C1', message(9).ts);
    assert.equal(saved.length, 2);
  });

  it('keeps who wrote a Slack message after a restart', async () => {
    const path = await tempFile();
    const before = new MessageIds(await loadMessageIds(path), createMessageIdWriter(path));
    await before.record({ ...message(1), author: { botId: 'B1', username: 'deploys' } });
    const after = new MessageIds(await loadMessageIds(path), createMessageIdWriter(path));
    assert.deepEqual(after.bySlack('C1', message(1).ts)?.author, { botId: 'B1', username: 'deploys' });
  });

  it('reads the bot or the person who wrote a Slack message', () => {
    assert.deepEqual(slackAuthorOf({ user: 'U1', username: 'ignored' }), { user: 'U1' });
    assert.deepEqual(slackAuthorOf({ user: 'U1', bot_id: 'B1', username: 'deploys' }), {
      botId: 'B1',
      username: 'deploys',
    });
    assert.deepEqual(slackAuthorOf({ bot_id: 'B1' }), { botId: 'B1' });
    assert.deepEqual(slackAuthorOf({}), {});
  });

  it('keeps the Slack file of a message from XMPP after a restart', async () => {
    const path = await tempFile();
    const before = new MessageIds(await loadMessageIds(path), createMessageIdWriter(path));
    await before.record({ ...message(1), originId: 'm1', sender: 'ann', fileId: 'F1' });
    const after = new MessageIds(await loadMessageIds(path), createMessageIdWriter(path));
    assert.equal(after.byXmppId(ROOM, 'm1')?.fileId, 'F1');
  });
});

describe('message ID file', () => {
  it('starts empty when there is no file', async () => {
    assert.deepEqual(await loadMessageIds(await tempFile()), emptyMessageIdState());
  });

  it('saves the latest state when writes overlap', async () => {
    const path = await tempFile();
    const save = createMessageIdWriter(path);
    const state: MessageIdState = emptyMessageIdState();
    const saves: Promise<void>[] = [];
    for (let n = 1; n <= 3; n++) {
      state.rooms[ROOM] = [...(state.rooms[ROOM] ?? []), { stanzaId: `s${n}`, channel: 'C1', ts: `${n}.0` }];
      saves.push(save(state));
    }
    await Promise.all(saves);
    assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), state);
  });

  it('refuses a corrupt file instead of starting over', async () => {
    const path = await tempFile();
    await writeFile(path, '{"version":1,"rooms":');
    await assert.rejects(loadMessageIds(path), /fix or delete it/);
  });

  it('refuses a room with an invalid entry', async () => {
    const path = await tempFile();
    await writeFile(path, JSON.stringify({ version: 1, rooms: { [ROOM]: [{ stanzaId: 'abc', channel: 'C1' }] } }));
    await assert.rejects(loadMessageIds(path), (error: Error) =>
      String((error.cause as Error).message).includes(`invalid entry for ${ROOM}`),
    );
  });

  it('refuses an entry whose file ID is not text', async () => {
    const path = await tempFile();
    const entry = { stanzaId: 'abc', channel: 'C1', ts: '1.1', fileId: true };
    await writeFile(path, JSON.stringify({ version: 1, rooms: { [ROOM]: [entry] } }));
    await assert.rejects(loadMessageIds(path), /fix or delete it/);
  });

  it('refuses an entry whose own id is not text', async () => {
    const path = await tempFile();
    const entry = { stanzaId: 'abc', channel: 'C1', ts: '1.1', messageId: 7 };
    await writeFile(path, JSON.stringify({ version: 1, rooms: { [ROOM]: [entry] } }));
    await assert.rejects(loadMessageIds(path), /fix or delete it/);
  });

  it('refuses an entry whose author is not a Slack person or bot', async () => {
    const path = await tempFile();
    const entry = { stanzaId: 'abc', channel: 'C1', ts: '1.1', author: { user: 7 } };
    await writeFile(path, JSON.stringify({ version: 1, rooms: { [ROOM]: [entry] } }));
    await assert.rejects(loadMessageIds(path), /fix or delete it/);
  });

  it('refuses an entry whose sender ID is not text', async () => {
    const path = await tempFile();
    const entry = { stanzaId: 'abc', channel: 'C1', ts: '1.1', originId: 7 };
    await writeFile(path, JSON.stringify({ version: 1, rooms: { [ROOM]: [entry] } }));
    await assert.rejects(loadMessageIds(path), /fix or delete it/);
  });
});
