import assert from 'node:assert';
import { describe, it } from 'node:test';
import type { RelayedMessage } from '../../bridge/message-ids.js';
import { relayToSlack, type SlackPost, sentAtLabel, withSentAt } from '../../bridge/relay-to-slack.js';

const ROOM = 'general@muc.example.org';
const SENT = new Date('2026-12-01T09:05:30Z');
const LABEL = '[<!date^1796115930^{date_short_pretty} {time}|2026-12-01 09:05 UTC>]';
const silent = { info: () => {}, warn: () => {}, error: () => {} };

const setUp = () => {
  const posts: SlackPost[] = [];
  const recorded: RelayedMessage[] = [];
  const relay = relayToSlack({
    bridges: { channelFor: (room) => (room === ROOM ? 'C1' : undefined) },
    puppets: { slackUsersIn: () => ({ byNick: new Map(), byJid: new Map() }) },
    rooms: { occupantAt: () => undefined },
    messageIds: {
      record: async (message) => {
        recorded.push(message);
      },
      bySlack: () => undefined,
      byStanzaId: () => undefined,
    },
    rootInSlack: async () => undefined,
    postMessage: async (post) => {
      posts.push(post);
      return { ts: '1796115999.000100' };
    },
    files: {
      files: {
        getUploadURLExternal: async () => assert.fail('uploaded'),
        completeUploadExternal: async () => assert.fail('uploaded'),
      },
      urlHosts: new Set(),
      maxBytes: 1024,
    },
    broadcastsIn: () => true,
    userGroupHandles: async () => new Map(),
    logger: silent,
  });
  return { posts, recorded, relay };
};

describe('withSentAt', () => {
  it('shows the time in each reader’s time zone, with a UTC fallback', () => {
    assert.equal(sentAtLabel(SENT), LABEL);
    assert.equal(withSentAt('hi', SENT), `${LABEL} hi`);
  });

  it('puts the time on its own line before a quote or code block', () => {
    assert.equal(withSentAt('> quoted', SENT), `${LABEL}\n> quoted`);
    assert.equal(withSentAt('```\ncode\n```', SENT), `${LABEL}\n\`\`\`\ncode\n\`\`\``);
  });
});

describe('relayToSlack', () => {
  it('posts a live room message as the sender and records its IDs', async () => {
    const { posts, recorded, relay } = setUp();
    await relay({ room: ROOM, nick: 'ann', body: 'hi & bye', mentions: [], stanzaId: 's1' });
    assert.deepEqual(posts, [{ channel: 'C1', text: 'hi &amp; bye', username: 'ann' }]);
    assert.deepEqual(recorded, [{ room: ROOM, stanzaId: 's1', channel: 'C1', ts: '1796115999.000100' }]);
  });

  it('marks a caught-up message with when it was sent', async () => {
    const { posts, relay } = setUp();
    await relay({ room: ROOM, nick: 'ann', body: 'hi', mentions: [], stanzaId: 's1' }, SENT);
    assert.equal(posts[0]?.text, `${LABEL} hi`);
  });

  it('posts nothing for a room without a bridge', async () => {
    const { posts, relay } = setUp();
    await relay({ room: 'other@muc.example.org', nick: 'ann', body: 'hi', mentions: [] });
    assert.deepEqual(posts, []);
  });
});
