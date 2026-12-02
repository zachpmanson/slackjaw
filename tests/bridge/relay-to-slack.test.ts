import assert from 'node:assert';
import { describe, it } from 'node:test';
import type { BridgeLogger } from '../../bridge/bridges.js';
import type { RelayedMessage } from '../../bridge/message-ids.js';
import {
  type RelayToSlackDeps,
  relayToSlack,
  type SlackPost,
  type SlackUpdate,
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
  options: Pick<RelayToSlackDeps, 'messageLength' | 'xmppFormat'> & Partial<Pick<RelayToSlackDeps, 'rootInSlack'>> = {},
) => {
  const posts: SlackPost[] = [];
  const updates: SlackUpdate[] = [];
  const deletes: string[] = [];
  const recorded: RelayedMessage[] = [];
  const relay = relayToSlack({
    bridges: { channelFor: (room) => (room === ROOM ? 'C1' : undefined) },
    puppets: { slackUsersIn: () => ({ byNick: new Map(), byJid: new Map() }) },
    rooms: { occupantAt: () => undefined },
    messageIds: {
      record: async (message) => {
        recorded.push(message);
      },
      byXmppId: (room, id) =>
        recorded.find(
          (message) => message.room === room && [message.stanzaId, message.originId, message.messageId].includes(id),
        ),
      bySlack: () => undefined,
    },
    rootInSlack: async () => undefined,
    deleteMessage: async (channel, ts) => {
      deletes.push(`${channel} ${ts}`);
    },
    updateMessage: async (update) => {
      updates.push(update);
    },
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
  return { posts, updates, deletes, recorded, relay };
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
    assert.deepEqual(recorded, [{ room: ROOM, stanzaId: 's1', sender: 'ann', channel: 'C1', ts: '1796115999.000100' }]);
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

  it('updates the Slack post when its sender corrects the message', async () => {
    const { posts, updates, recorded, relay } = setUp();
    const original = { room: ROOM, nick: 'ann', mentions: [], originId: 'm1', occupantId: 'occ-ann' };
    await relay({ ...original, body: 'helo', stanzaId: 's1' });
    await relay({ ...original, body: 'hello <you>', stanzaId: 's2', originId: 'm2', replaces: 'm1' });
    assert.equal(recorded[0]?.originId, 'm1');
    assert.equal(posts.length, 1);
    assert.deepEqual(updates, [{ channel: 'C1', ts: '1796115999.000100', text: 'hello &lt;you&gt;' }]);
  });

  it('records both IDs a room message from XMPP was sent with, and takes a correction naming either', async () => {
    const { posts, updates, recorded, relay } = setUp();
    const original = { room: ROOM, nick: 'ann', mentions: [], occupantId: 'occ-ann' };
    await relay({ ...original, body: 'helo', stanzaId: 's1', originId: 'o1', messageId: 'i1' });
    assert.equal(recorded[0]?.originId, 'o1');
    assert.equal(recorded[0]?.messageId, 'i1');
    await relay({ ...original, body: 'hello', stanzaId: 's2', replaces: 'o1' });
    await relay({ ...original, body: 'hello!', stanzaId: 's3', replaces: 'i1' });
    assert.equal(posts.length, 1);
    assert.deepEqual(
      updates.map(({ text }) => text),
      ['hello', 'hello!'],
    );
  });

  it('keeps a corrected /me action an action in Slack', async () => {
    const { posts, updates, relay } = setUp();
    const original = { room: ROOM, nick: 'ann', mentions: [], originId: 'm1' };
    await relay({ ...original, body: '/me waves', stanzaId: 's1' });
    await relay({ ...original, body: '/me waves back', stanzaId: 's2', originId: 'm2', replaces: 'm1' });
    assert.equal(updates[0]?.text, posts[0]?.text.replace('waves', 'waves back'));
  });

  it('skips a correction from another occupant, even under the same nick', async () => {
    const { posts, updates, relay } = setUp();
    await relay({
      room: ROOM,
      nick: 'ann',
      body: 'mine',
      mentions: [],
      stanzaId: 's1',
      originId: 'm1',
      occupantId: 'a',
    });
    await relay({
      room: ROOM,
      nick: 'ann',
      body: 'not yours',
      mentions: [],
      stanzaId: 's2',
      occupantId: 'b',
      replaces: 'm1',
    });
    await relay({ room: ROOM, nick: 'bob', body: 'nor mine', mentions: [], stanzaId: 's3', replaces: 'm1' });
    assert.equal(posts.length, 1);
    assert.deepEqual(updates, []);
  });

  it('skips a correction of a message it never relayed, rather than posting it as new', async () => {
    const { posts, updates, relay } = setUp();
    await relay({ room: ROOM, nick: 'ann', body: 'fixed', mentions: [], stanzaId: 's2', replaces: 'unknown' });
    assert.deepEqual(posts, []);
    assert.deepEqual(updates, []);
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
        sender: 'ann',
        channel: 'C1',
        ts: '1796115999.000100',
        laterPartsTs: ['1796115999.000200', '1796115999.000300'],
      },
    ]);
  });

  it('corrects a split message part by part, posting parts it now needs', async () => {
    const { posts, updates, deletes, recorded, relay } = setUp(NO_FILES, silent, { messageLength: 100 });
    const original = { room: ROOM, nick: 'ann', mentions: [], originId: 'm1' };
    await relay({ ...original, body: `${'a'.repeat(60)}\n${'b'.repeat(60)}`, stanzaId: 's9' });
    await relay({
      ...original,
      body: `${'A'.repeat(60)}\n${'B'.repeat(60)}\n${'C'.repeat(60)}`,
      stanzaId: 's10',
      originId: 'm2',
      replaces: 'm1',
    });
    assert.deepEqual(
      updates.map(({ ts, text }) => [ts, text]),
      [
        ['1796115999.000100', 'A'.repeat(60)],
        ['1796115999.000200', 'B'.repeat(60)],
      ],
    );
    assert.equal(posts[2]?.text, 'C'.repeat(60));
    assert.deepEqual(deletes, []);
    assert.deepEqual(recorded.at(-1)?.laterPartsTs, ['1796115999.000200', '1796115999.000300']);
  });

  it('deletes the parts a shorter correction no longer needs', async () => {
    const { updates, deletes, recorded, relay } = setUp(NO_FILES, silent, { messageLength: 100 });
    const original = { room: ROOM, nick: 'ann', mentions: [], originId: 'm1' };
    await relay({ ...original, body: `${'a'.repeat(60)}\n${'b'.repeat(60)}`, stanzaId: 's9' });
    await relay({ ...original, body: 'short', stanzaId: 's10', originId: 'm2', replaces: 'm1' });
    assert.deepEqual(updates, [{ channel: 'C1', ts: '1796115999.000100', text: 'short' }]);
    assert.deepEqual(deletes, ['C1 1796115999.000200']);
    assert.equal(recorded.at(-1)?.laterPartsTs, undefined);
    assert.equal(recorded.at(-1)?.originId, 'm1');
  });

  it('keeps every part in the thread of a reply', async () => {
    const posts: SlackPost[] = [];
    const relay = relayToSlack({
      bridges: { channelFor: () => 'C1' },
      puppets: { slackUsersIn: () => ({ byNick: new Map(), byJid: new Map() }) },
      rooms: { occupantAt: () => undefined },
      messageIds: {
        record: async () => {},
        byXmppId: () => undefined,
        bySlack: () => undefined,
      },
      updateMessage: async () => assert.fail('updated'),
      deleteMessage: async () => assert.fail('deleted'),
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

  it('posts a message whose thread is the XMPP id of a bridged room message into that message’s thread', async () => {
    const { posts, recorded, relay } = setUp();
    recorded.push(
      { room: ROOM, stanzaId: 'room-1', originId: 'slack-origin', channel: 'C1', ts: '1796110000.000100' },
      {
        room: ROOM,
        stanzaId: 'room-2',
        originId: 'xmpp-id',
        sender: 'bob',
        channel: 'C1',
        ts: '1796110000.000300',
        threadTs: '1796110000.000100',
      },
    );
    for (const thread of ['room-1', 'slack-origin', 'room-2', 'xmpp-id', 'unknown']) {
      await relay({ room: ROOM, nick: 'ann', body: thread, mentions: [], thread });
    }
    assert.deepEqual(
      posts.map((post) => post.thread_ts),
      ['1796110000.000100', '1796110000.000100', '1796110000.000100', '1796110000.000100', undefined],
    );
  });

  it('threads under a message from XMPP by its <origin-id> or its own id, when they differ', async () => {
    const { posts, relay } = setUp();
    await relay({
      room: ROOM,
      nick: 'bob',
      body: 'root',
      mentions: [],
      stanzaId: 's1',
      originId: 'o1',
      messageId: 'i1',
    });
    await relay({ room: ROOM, nick: 'ann', body: 'by origin', mentions: [], thread: 'o1' });
    await relay({ room: ROOM, nick: 'ann', body: 'by id', mentions: [], thread: 'i1' });
    await relay({ room: ROOM, nick: 'ann', body: 'reply', mentions: [], reply: { id: 'o1', fallback: [] } });
    assert.deepEqual(
      posts.map((post) => post.thread_ts),
      [undefined, '1796115999.000100', '1796115999.000100', '1796115999.000100'],
    );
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
    assert.deepEqual(recorded, [
      { room: ROOM, stanzaId: 's2', sender: 'ann', fileId: 'F9', channel: 'C1', ts: '1796116000.000200' },
    ]);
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

describe('relayToSlack with a file it can name', () => {
  const FILE_URL = 'https://chat.example.org/upload/abc/chart.png';
  const SHARED_TS = '1796116100.000100';

  const sharedUploads = () => {
    const completed: { thread_ts?: string; initial_comment?: string }[] = [];
    let shares = 0;
    const files: RelayToSlackDeps['files'] = {
      files: {
        getUploadURLExternal: async () => ({
          upload_url: 'https://files.slack.com/upload/v1/xyz',
          file_id: `F${shares + 1}`,
        }),
        completeUploadExternal: async ({ channel_id, thread_ts, initial_comment, files: [{ id }] }) => {
          completed.push({ ...(thread_ts ? { thread_ts } : {}), ...(initial_comment ? { initial_comment } : {}) });
          shares += 1;
          return { files: [{ id, shares: { public: { [channel_id]: [{ ts: `1796116100.00010${shares - 1}` }] } } }] };
        },
        info: async () => assert.fail('looked up'),
      },
      urlHosts: new Set(['chat.example.org']),
      maxBytes: 1024,
      fetcher: async () => new Response('png'),
    };
    return { completed, files };
  };

  const settled = async (done: () => boolean) => {
    for (let tries = 0; tries < 200 && !done(); tries++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  };

  const file = { room: ROOM, nick: 'ann', mentions: [], occupantId: 'occ-ann', oobUrl: FILE_URL };

  it('records the file under its room ID and its own id, so corrections and retractions find it', async () => {
    const { completed, files } = sharedUploads();
    const { recorded, relay } = setUp(files);
    await relay({ ...file, body: FILE_URL, stanzaId: 's1', originId: 'm1' });
    await settled(() => recorded.length > 0);
    assert.deepEqual(completed, [{ initial_comment: 'File from ann' }]);
    assert.deepEqual(recorded, [
      {
        room: ROOM,
        stanzaId: 's1',
        originId: 'm1',
        sender: 'ann occupant occ-ann',
        fileId: 'F1',
        channel: 'C1',
        ts: SHARED_TS,
      },
    ]);
  });

  it('takes the caption from the link’s <desc> when it has one', async () => {
    const { completed, files } = sharedUploads();
    const { relay } = setUp(files);
    await relay({ ...file, body: `look at this\n${FILE_URL}`, oobDesc: 'Q3 *chart*', stanzaId: 's1' });
    assert.deepEqual(completed, [{ initial_comment: 'ann: Q3 *chart*' }]);
  });

  it('takes the caption from the body without the link when there is no <desc>', async () => {
    const { completed, files } = sharedUploads();
    const { relay } = setUp(files);
    await relay({ ...file, body: `look at this\n${FILE_URL}`, stanzaId: 's1' });
    assert.deepEqual(completed, [{ initial_comment: 'ann: look at this' }]);
  });

  it('uploads a reply to a bridged message into its thread, without the reply’s quote in the caption', async () => {
    const { completed, files } = sharedUploads();
    const { recorded, relay } = setUp(files);
    await relay({ room: ROOM, nick: 'bob', body: 'where is the chart?', mentions: [], stanzaId: 's0' });
    const quote = '> bob: where is the chart?\n';
    await relay({
      ...file,
      body: `${quote}here\n${FILE_URL}`,
      stanzaId: 's1',
      reply: { id: 's0', fallback: [{ start: 0, end: quote.length }] },
    });
    assert.deepEqual(completed, [{ thread_ts: '1796115999.000100', initial_comment: 'ann: here' }]);
    await settled(() => recorded.length > 1);
    assert.equal(recorded[1]?.threadTs, '1796115999.000100');
  });

  it('uploads a file whose <thread> is a bridged message’s XMPP id into that message’s thread', async () => {
    const { completed, files } = sharedUploads();
    const { relay } = setUp(files);
    await relay({ room: ROOM, nick: 'bob', body: 'chart please', mentions: [], stanzaId: 's0', originId: 'm0' });
    await relay({ ...file, body: FILE_URL, stanzaId: 's1', thread: 'm0' });
    assert.deepEqual(completed, [{ thread_ts: '1796115999.000100', initial_comment: 'File from ann' }]);
  });

  it('uploads a file whose <thread> is a Slack ts into that thread', async () => {
    const { completed, files } = sharedUploads();
    const { relay } = setUp(files, silent, {
      rootInSlack: async (channel, ts) =>
        channel === 'C1' && ts === '1796115000.000200' ? '1796115000.000100' : undefined,
    });
    await relay({ ...file, body: FILE_URL, stanzaId: 's1', thread: '1796115000.000200' });
    assert.deepEqual(completed, [{ thread_ts: '1796115000.000100', initial_comment: 'File from ann' }]);
  });

  it('replies into the thread of an earlier file, by its room ID', async () => {
    const { files } = sharedUploads();
    const { posts, recorded, relay } = setUp(files);
    await relay({ ...file, body: FILE_URL, stanzaId: 's1', originId: 'm1' });
    await settled(() => recorded.length > 0);
    await relay({ room: ROOM, nick: 'bob', body: 'nice', mentions: [], stanzaId: 's2', thread: 's1' });
    assert.deepEqual(posts, [{ channel: 'C1', text: 'nice', username: 'bob', thread_ts: SHARED_TS }]);
  });

  it('changes the upload’s comment when its sender corrects the caption', async () => {
    const { files } = sharedUploads();
    const { posts, updates, recorded, relay } = setUp(files);
    await relay({ ...file, body: `chart\n${FILE_URL}`, oobDesc: 'chart', stanzaId: 's1', originId: 'm1' });
    await settled(() => recorded.length > 0);
    await relay({
      ...file,
      body: `Q3 chart\n${FILE_URL}`,
      oobDesc: 'Q3 chart',
      stanzaId: 's2',
      originId: 'm2',
      replaces: 'm1',
    });
    await relay({ ...file, oobUrl: undefined, body: 'final chart', stanzaId: 's3', originId: 'm3', replaces: 'm1' });
    await relay({ ...file, body: FILE_URL, stanzaId: 's4', originId: 'm4', replaces: 'm1' });
    assert.deepEqual(posts, []);
    assert.deepEqual(updates, [
      { channel: 'C1', ts: SHARED_TS, text: 'ann: Q3 chart' },
      { channel: 'C1', ts: SHARED_TS, text: 'ann: final chart' },
      { channel: 'C1', ts: SHARED_TS, text: 'File from ann' },
    ]);
  });

  it('skips a correction that turns a text message into a file', async () => {
    const { files } = sharedUploads();
    const { posts, updates, relay } = setUp(files);
    await relay({ room: ROOM, nick: 'ann', body: 'soon', mentions: [], stanzaId: 's1', originId: 'm1' });
    await relay({ ...file, occupantId: undefined, body: FILE_URL, stanzaId: 's2', replaces: 'm1' });
    assert.equal(posts.length, 1);
    assert.deepEqual(updates, []);
  });

  it('posts a file on another host as a message with its link, even when the body leaves the link out', async () => {
    const infos: unknown[] = [];
    const { posts, relay } = setUp(
      { ...NO_FILES, unlistedHosts: new Set() },
      { ...silent, info: (message: unknown) => infos.push(message) },
    );
    const elsewhere = 'https://files.example.net/x/chart.png';
    await relay({ room: ROOM, nick: 'ann', body: 'chart', oobUrl: elsewhere, mentions: [], stanzaId: 's1' });
    await relay({ room: ROOM, nick: 'ann', body: elsewhere, oobUrl: elsewhere, mentions: [], stanzaId: 's2' });
    assert.deepEqual(
      posts.map((post) => post.text),
      [`chart\n${elsewhere}`, elsewhere],
    );
    assert.deepEqual(infos, [
      'Posting XMPP file links on files.example.net to Slack as links: files.example.net is not in XMPP_FILE_URL_HOSTS',
    ]);
  });
});
