import assert from 'node:assert';
import { describe, it } from 'node:test';
import { type JoinPartNotice, JoinPartNotices, joinPartText } from '../../bridge/join-part.js';
import type { OccupantPresence } from '../../bridge/occupants.js';

const ROOM = 'general@muc.example.org';
const silent = { info: () => {}, warn: () => {}, error: () => {} };
const LIVE = { live: true, fromBridge: false };
const BURST = { live: false, fromBridge: false };
const PUPPET = { live: true, fromBridge: true };

const joined = (nick: string): OccupantPresence => ({ kind: 'available', room: ROOM, nick });
const left = (nick: string): OccupantPresence => ({ kind: 'left', room: ROOM, nick });

const setUp = (bridgeNicks: string[] = []) => {
  const posted: JoinPartNotice[] = [];
  const notices = new JoinPartNotices({
    channelFor: (room) => (room === ROOM ? 'C1' : undefined),
    isBridgeOccupant: (_room, nick) => bridgeNicks.includes(nick),
    post: async (notice) => {
      posted.push(notice);
    },
    delayMs: 60_000,
    logger: silent,
  });
  return { notices, posted, texts: () => posted.map(({ text }) => text) };
};

describe('joinPartText', () => {
  it('names who joined and who left', () => {
    assert.equal(joinPartText(['alice'], []), 'alice joined the room');
    assert.equal(joinPartText([], ['alice', 'bob', 'carol']), 'alice, bob and carol left the room');
    assert.equal(joinPartText(['alice', 'bob'], ['<carol>']), 'alice and bob joined and &lt;carol&gt; left the room');
  });
});

describe('JoinPartNotices', () => {
  it('posts a join and a leave in the room’s channel', async () => {
    const { notices, posted } = setUp();
    notices.observe(joined('alice'), LIVE);
    await notices.flush(ROOM);
    notices.observe(left('alice'), LIVE);
    await notices.flush(ROOM);
    assert.deepEqual(posted, [
      { channel: 'C1', text: 'alice joined the room' },
      { channel: 'C1', text: 'alice left the room' },
    ]);
    notices.reset();
  });

  it('skips the people already in the room when the bridge joins', async () => {
    const { notices, texts } = setUp();
    notices.observe(joined('alice'), BURST);
    notices.observe(joined('alice'), LIVE);
    await notices.flush(ROOM);
    assert.deepEqual(texts(), []);
    notices.observe(left('alice'), LIVE);
    await notices.flush(ROOM);
    assert.deepEqual(texts(), ['alice left the room']);
  });

  it('skips the bridge and its puppets', async () => {
    const { notices, texts } = setUp(['Bob Slack']);
    notices.observe(joined('slack'), PUPPET);
    notices.observe(joined('Bob Slack'), LIVE);
    await notices.flush(ROOM);
    notices.observe(left('slack'), PUPPET);
    notices.observe(left('Bob Slack'), LIVE);
    await notices.flush(ROOM);
    assert.deepEqual(texts(), []);
    notices.reset();
  });

  it('skips nick changes', async () => {
    const { notices, texts } = setUp();
    notices.observe(joined('alice'), BURST);
    notices.observe({ kind: 'renamed', room: ROOM, nick: 'alice', newNick: 'ally' }, LIVE);
    notices.observe(joined('ally'), LIVE);
    await notices.flush(ROOM);
    assert.deepEqual(texts(), []);
    notices.observe(left('ally'), LIVE);
    await notices.flush(ROOM);
    assert.deepEqual(texts(), ['ally left the room']);
  });

  it('skips status changes of people already in the room', async () => {
    const { notices, texts } = setUp();
    notices.observe(joined('alice'), BURST);
    notices.observe(joined('alice'), LIVE);
    await notices.flush(ROOM);
    assert.deepEqual(texts(), []);
  });

  it('posts nothing for someone who leaves and comes back before the notice', async () => {
    const { notices, texts } = setUp();
    notices.observe(joined('alice'), BURST);
    notices.observe(left('alice'), LIVE);
    notices.observe(joined('alice'), LIVE);
    notices.observe(joined('bob'), LIVE);
    notices.observe(left('bob'), LIVE);
    await notices.flush(ROOM);
    assert.deepEqual(texts(), []);
    notices.reset();
  });

  it('puts everyone who joined or left in one notice', async () => {
    const { notices, texts } = setUp();
    notices.observe(joined('carol'), BURST);
    for (const nick of ['alice', 'bob']) {
      notices.observe(joined(nick), LIVE);
    }
    notices.observe(left('carol'), LIVE);
    await notices.flush(ROOM);
    assert.deepEqual(texts(), ['alice and bob joined and carol left the room']);
  });

  it('ignores leaves of people it never saw join', async () => {
    const { notices, texts } = setUp();
    notices.observe(left('ghost'), LIVE);
    await notices.flush(ROOM);
    assert.deepEqual(texts(), []);
  });

  it('waits before posting, so a reconnect storm becomes one notice', async () => {
    const posted: string[] = [];
    const notices = new JoinPartNotices({
      channelFor: () => 'C1',
      isBridgeOccupant: () => false,
      post: async ({ text }) => {
        posted.push(text);
      },
      delayMs: 20,
      logger: silent,
    });
    notices.observe(joined('alice'), LIVE);
    notices.observe(joined('bob'), LIVE);
    assert.deepEqual(posted, []);
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.deepEqual(posted, ['alice and bob joined the room']);
  });

  it('forgets everything on reconnect', async () => {
    const { notices, texts } = setUp();
    notices.observe(joined('alice'), LIVE);
    notices.reset();
    await notices.flush(ROOM);
    assert.deepEqual(texts(), []);
  });
});
