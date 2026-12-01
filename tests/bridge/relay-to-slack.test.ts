import assert from 'node:assert';
import { describe, it } from 'node:test';
import type { BridgeLogger } from '../../bridge/bridges.js';
import type { RelayedMessage } from '../../bridge/message-ids.js';
import {
  type RelayToSlackDeps,
  relayToSlack,
  type SlackPost,
  sentAtLabel,
  withSentAt,
} from '../../bridge/relay-to-slack.js';

const ROOM = 'general@muc.example.org';
const SENT = new Date('2026-12-01T09:05:30Z');
const LABEL = '[<!date^1796115930^{date_short_pretty} {time}|2026-12-01 09:05 UTC>]';
const silent = { info: () => {}, warn: () => {}, error: () => {} };

const NO_FILES: RelayToSlackDeps['files'] = {
  files: {
    getUploadURLExternal: async () => assert.fail('uploaded'),
    completeUploadExternal: async () => assert.fail('uploaded'),
    info: async () => assert.fail('looked up'),
  },
  urlHosts: new Set(),
  maxBytes: 1024,
};

const FILE_URL = 'https://chat.example.org/upload/a/report.pdf';

const commentedUploads = () => {
  const comments: (string | undefined)[] = [];
  const files: RelayToSlackDeps['files'] = {
    files: {
      getUploadURLExternal: async () => ({ upload_url: 'https://files.slack.com/upload/v1/x', file_id: 'F1' }),
      completeUploadExternal: async ({ initial_comment }) => {
        comments.push(initial_comment);
        return {};
      },
      info: async () => ({}),
    },
    urlHosts: new Set(['chat.example.org']),
    maxBytes: 1024,
    fetcher: async (url) => new Response(String(url).startsWith('https://files.slack.com/') ? null : 'pdf'),
  };
  return { comments, files };
};

const setUp = (
  files: RelayToSlackDeps['files'] = NO_FILES,
  logger: BridgeLogger = silent,
  options: Pick<RelayToSlackDeps, 'messageLength' | 'xmppFormat'> = {},
) => {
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
      return { ts: `1796115999.${String(posts.length * 100).padStart(6, '0')}` };
    },
    files,
    broadcastsIn: () => true,
    userGroupHandles: async () => new Map(),
    logger,
    ...options,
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

  it('posts a /me action in italics under the sender’s nick', async () => {
    const { posts, recorded, relay } = setUp();
    await relay({ room: ROOM, nick: 'ann', body: '/me waves *hard* & leaves', mentions: [], stanzaId: 's2' });
    assert.deepEqual(posts, [{ channel: 'C1', text: '_waves *hard* &amp; leaves_', username: 'ann' }]);
    assert.equal(recorded[0]?.stanzaId, 's2');
  });

  it('posts a bare /me as it is', async () => {
    const { posts, relay } = setUp();
    await relay({ room: ROOM, nick: 'ann', body: '/me', mentions: [] });
    assert.equal(posts[0]?.text, '/me');
  });

  it('keeps the time of a caught-up action outside its italics', async () => {
    const { posts, relay } = setUp();
    await relay({ room: ROOM, nick: 'ann', body: '/me waves', mentions: [] }, SENT);
    assert.equal(posts[0]?.text, `${LABEL} _waves_`);
  });

  it('marks a caught-up message with when it was sent', async () => {
    const { posts, relay } = setUp();
    await relay({ room: ROOM, nick: 'ann', body: 'hi', mentions: [], stanzaId: 's1' }, SENT);
    assert.equal(posts[0]?.text, `${LABEL} hi`);
  });

  it('uploads a live file with no time', async () => {
    const { comments, files } = commentedUploads();
    const { posts, relay } = setUp(files);
    await relay({ room: ROOM, nick: 'ann', body: FILE_URL, oobUrl: FILE_URL, mentions: [] });
    assert.deepEqual(comments, ['File from ann']);
    assert.deepEqual(posts, []);
  });

  it('starts a caught-up file’s comment with when it was sent', async () => {
    const { comments, files } = commentedUploads();
    const { posts, relay } = setUp(files);
    await relay({ room: ROOM, nick: 'ann', body: FILE_URL, oobUrl: FILE_URL, mentions: [] }, SENT);
    assert.deepEqual(comments, [`${LABEL} File from ann`]);
    assert.deepEqual(posts, []);
  });

  it('posts nothing for a room without a bridge', async () => {
    const { posts, relay } = setUp();
    await relay({ room: 'other@muc.example.org', nick: 'ann', body: 'hi', mentions: [] });
    assert.deepEqual(posts, []);
  });
});

describe('relayToSlack with a long message', () => {
  const CODE = Array.from({ length: 4 }, (_, index) => `line ${index} `.padEnd(40, '-'));

  it('posts it in parts, in order, as the sender in the same thread, and records every part', async () => {
    const { posts, recorded, relay } = setUp(NO_FILES, silent, { messageLength: 100 });
    const lines = ['first'.padEnd(60, '.'), 'second'.padEnd(60, '.'), 'third'.padEnd(60, '.')];
    await relay({
      room: ROOM,
      nick: 'ann',
      body: lines.join('\n'),
      mentions: [],
      stanzaId: 's9',
    });
    assert.deepEqual(
      posts.map((post) => post.text),
      lines,
    );
    assert.ok(posts.every((post) => post.username === 'ann'));
    assert.deepEqual(recorded, [
      {
        room: ROOM,
        stanzaId: 's9',
        channel: 'C1',
        ts: '1796115999.000100',
        laterPartsTs: ['1796115999.000200', '1796115999.000300'],
      },
    ]);
  });

  it('keeps every part in the thread of a reply', async () => {
    const posts: SlackPost[] = [];
    const relay = relayToSlack({
      bridges: { channelFor: () => 'C1' },
      puppets: { slackUsersIn: () => ({ byNick: new Map(), byJid: new Map() }) },
      rooms: { occupantAt: () => undefined },
      messageIds: { record: async () => {}, bySlack: () => undefined, byStanzaId: () => undefined },
      rootInSlack: async () => '1796110000.000100',
      postMessage: async (post) => {
        posts.push(post);
        return { ts: `1796115999.00000${posts.length}` };
      },
      files: NO_FILES,
      broadcastsIn: () => true,
      userGroupHandles: async () => new Map(),
      messageLength: 100,
      logger: silent,
    });
    await relay({
      room: ROOM,
      nick: 'ann',
      body: `${'a'.repeat(80)}\n${'b'.repeat(80)}`,
      mentions: [],
      thread: '1796110000.000200',
    });
    assert.equal(posts.length, 2);
    assert.ok(posts.every((post) => post.thread_ts === '1796110000.000100'));
  });

  it('marks only the first part of a caught-up message with when it was sent', async () => {
    const { posts, relay } = setUp(NO_FILES, silent, { messageLength: 200 });
    await relay({ room: ROOM, nick: 'ann', body: `${'a'.repeat(100)}\n${'b'.repeat(100)}`, mentions: [] }, SENT);
    assert.deepEqual(
      posts.map((post) => post.text),
      [`${LABEL} ${'a'.repeat(100)}`, 'b'.repeat(100)],
    );
  });

  for (const [xmppFormat, body, link] of [
    [
      'styling',
      `see https://example.org/${'p'.repeat(60)}\n\`\`\`\n${CODE.join('\n')}\n\`\`\``,
      `https://example.org/${'p'.repeat(60)}`,
    ],
    [
      'markdown',
      `see [the docs](https://example.org/${'p'.repeat(60)})\n\`\`\`ts\n${CODE.join('\n')}\n\`\`\``,
      `<https://example.org/${'p'.repeat(60)}|the docs>`,
    ],
  ] as const) {
    it(`keeps links whole and code blocks closed in each part, from ${xmppFormat}`, async () => {
      const { posts, relay } = setUp(NO_FILES, silent, { messageLength: 100, xmppFormat });
      await relay({ room: ROOM, nick: 'ann', body, mentions: [] });
      const texts = posts.map((post) => post.text);
      assert.ok(texts.length > 2);
      assert.ok(texts.every((text) => text.length <= 100 && (text.split('```').length - 1) % 2 === 0));
      assert.ok(texts[0]?.includes(link));
      assert.deepEqual(
        texts.flatMap((text) => text.split('\n')).filter((line) => line.startsWith('line ')),
        CODE,
      );
    });
  }
});

describe('relayToSlack with a file', () => {
  const FILE_URL = 'https://chat.example.org/upload/abc/a.png';

  const uploads = (infoShares: Record<string, { ts?: string }[]>[]): RelayToSlackDeps['files'] => {
    let infoCalls = 0;
    return {
      files: {
        getUploadURLExternal: async () => ({ upload_url: 'https://files.slack.com/upload/v1/xyz', file_id: 'F9' }),
        completeUploadExternal: async () => ({ files: [{ id: 'F9' }] }),
        info: async () => ({ file: { id: 'F9', shares: { public: infoShares[infoCalls++] ?? {} } } }),
      },
      urlHosts: new Set(['chat.example.org']),
      maxBytes: 1024,
      fetcher: async () => new Response('png'),
      shareWaitsMs: [0, 0],
    };
  };

  const settled = async (done: () => boolean) => {
    for (let tries = 0; tries < 200 && !done(); tries++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  };

  it('records the uploaded file once Slack says where it posted it', async () => {
    const { posts, recorded, relay } = setUp(uploads([{}, { C1: [{ ts: '1796116000.000200' }] }]));
    await relay({ room: ROOM, nick: 'ann', body: FILE_URL, oobUrl: FILE_URL, mentions: [], stanzaId: 's2' });
    await settled(() => recorded.length > 0);
    assert.deepEqual(posts, []);
    assert.deepEqual(recorded, [{ room: ROOM, stanzaId: 's2', channel: 'C1', ts: '1796116000.000200' }]);
  });

  it('records nothing, and says so, when Slack never reports the post', async () => {
    const warnings: unknown[] = [];
    const { recorded, relay } = setUp(uploads([]), {
      ...silent,
      warn: (message: unknown) => {
        warnings.push(message);
      },
    });
    await relay({ room: ROOM, nick: 'ann', body: FILE_URL, oobUrl: FILE_URL, mentions: [], stanzaId: 's3' });
    await settled(() => warnings.length > 0);
    assert.deepEqual(recorded, []);
    assert.deepEqual(warnings, ['Slack never reported where it posted the file from s3']);
  });
});
