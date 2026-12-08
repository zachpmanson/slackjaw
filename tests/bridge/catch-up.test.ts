import assert from 'node:assert';
import { describe, it } from 'node:test';
import {
  ARCHIVE_PAGE_SIZE,
  archiveRange,
  CatchUp,
  type CatchUpDeps,
  type CaughtUpChange,
  collectRoomMissed,
  collectSlackMissed,
  findSlackChanges,
  type HistoryMessage,
  type HistoryPage,
  keepNewest,
  MAX_ACTIVE_THREADS,
  Pacer,
  type RoomArchive,
  readSlackThread,
  type SlackHistory,
  type ThreadRead,
} from '../../bridge/catch-up.js';
import type { ArchiveRequest } from '../../bridge/mam-stanzas.js';
import { emptyMessageIdState, MessageIds, type RelayedMessage } from '../../bridge/message-ids.js';
import { emptyPositionState, type PositionState, Positions } from '../../bridge/positions.js';
import type { RoomMessage, SlackMessage } from '../../bridge/relay.js';
import type { ArchivedRoomMessage } from '../../bridge/xmpp-rooms.js';

const CHANNEL = 'C1';
const ROOM = 'general@muc.example.org';
const NOW = new Date('2026-12-01T12:00:00Z');
const NOW_SECONDS = NOW.getTime() / 1000;
const DAY_SECONDS = 24 * 3600;
const silent = { info: () => {}, warn: () => {}, error: () => {} };

const ts = (secondsAgo: number) => `${NOW_SECONDS - secondsAgo}.000100`;

const said = (secondsAgo: number, text = `said ${secondsAgo}s ago`, extra: Partial<HistoryMessage> = {}) => ({
  channel: CHANNEL,
  ts: ts(secondsAgo),
  user: 'U1',
  text,
  ...extra,
});

const fakeSlack = (messages: HistoryMessage[], pageSize = 2, replies: Record<string, HistoryMessage[]> = {}) => {
  const calls: string[] = [];
  const page = (list: HistoryMessage[], oldest: string, cursor?: string): HistoryPage => {
    const newestFirst = list.filter((message) => Number(message.ts) > Number(oldest)).reverse();
    const from = Number(cursor ?? 0);
    const next = from + pageSize;
    return {
      messages: newestFirst.slice(from, next),
      ...(next < newestFirst.length ? { nextCursor: String(next) } : {}),
    };
  };
  const slack: SlackHistory = {
    history: async (channel, oldest, cursor) => {
      calls.push(`history ${channel} ${oldest} ${cursor ?? ''}`.trim());
      return page(messages, oldest, cursor);
    },
    replies: async (channel, threadTs, oldest, cursor) => {
      calls.push(`replies ${channel} ${threadTs}`);
      const thread = replies[threadTs] ?? [];
      const root = messages.find((message) => message.ts === threadTs);
      return { messages: [...(root ? [root] : []), ...page(thread, oldest, cursor).messages.reverse()] };
    },
  };
  return { slack, calls };
};

const archived = (n: number, text: string | null = `room ${n}`): ArchivedRoomMessage => ({
  stanzaId: `s${n}`,
  sentAt: new Date(NOW.getTime() - (100 - n) * 1000),
  ...(text === null ? {} : { message: { room: ROOM, nick: 'ann', body: text, mentions: [], stanzaId: `s${n}` } }),
});

const fakeArchive = (messages: ArchivedRoomMessage[], pageSize = 3) => {
  const requests: ArchiveRequest[] = [];
  const archive: RoomArchive = async (_room, request) => {
    requests.push(request);
    const inRange = messages.filter((message) => message.sentAt >= request.start);
    const end = request.before ? inRange.findIndex((message) => message.stanzaId === request.before) : inRange.length;
    const begin = Math.max(0, end - Math.min(pageSize, request.max));
    const page = inRange.slice(begin, end);
    return { messages: page, complete: begin === 0, ...(page[0] ? { first: page[0].stanzaId } : {}) };
  };
  return { archive, requests };
};

const all = () => true;

describe('keepNewest', () => {
  it('keeps everything up to the limit', () => {
    assert.deepEqual(keepNewest([1, 2, 3], all, 3), { messages: [1, 2, 3], dropped: 0 });
  });

  it('drops the wanted messages beyond the limit and everything before them', () => {
    const odd = (n: number) => n % 2 === 1;
    assert.deepEqual(keepNewest([1, 2, 3, 4, 5, 6], odd, 2), { messages: [2, 3, 4, 5, 6], dropped: 1 });
  });
});

describe('collectSlackMissed', () => {
  it('returns the messages after the position, oldest first, across pages', async () => {
    const { slack } = fakeSlack([said(50), said(40), said(30), said(20), said(10)]);
    const { messages, dropped } = await collectSlackMissed(slack, CHANNEL, ts(45), 10, all);
    assert.deepEqual(
      messages.map((message) => message.ts),
      [ts(40), ts(30), ts(20), ts(10)],
    );
    assert.equal(dropped, 0);
  });

  it('keeps the newest messages when more were missed than the limit', async () => {
    const { slack } = fakeSlack([said(50), said(40), said(30), said(20), said(10)], 10);
    const { messages, dropped } = await collectSlackMissed(slack, CHANNEL, ts(60), 2, all);
    assert.deepEqual(
      messages.map((message) => message.ts),
      [ts(20), ts(10)],
    );
    assert.equal(dropped, 3);
  });

  it('stops paging once it has more than the limit', async () => {
    const { slack, calls } = fakeSlack([said(60), said(50), said(40), said(30), said(20), said(10)], 2);
    await collectSlackMissed(slack, CHANNEL, ts(70), 2, all);
    assert.equal(calls.filter((call) => call.startsWith('history')).length, 2);
  });

  it('does not count unwanted messages against the limit', async () => {
    const bot = { bot_id: 'B1' };
    const { slack } = fakeSlack([said(50), said(40, 'bot', bot), said(30, 'bot', bot), said(20)], 10);
    const wanted = (message: HistoryMessage) => !message.bot_id;
    const { messages, dropped } = await collectSlackMissed(slack, CHANNEL, ts(60), 2, wanted);
    assert.equal(messages.length, 4);
    assert.equal(dropped, 0);
  });

  it('adds new replies in threads whose roots it found, in time order', async () => {
    const root = said(50, 'root', { thread_ts: ts(50), latest_reply: ts(15) });
    const reply = said(15, 'reply', { thread_ts: ts(50) });
    const { slack, calls } = fakeSlack([root, said(30)], 10, { [ts(50)]: [reply] });
    const { messages } = await collectSlackMissed(slack, CHANNEL, ts(60), 10, all);
    assert.deepEqual(
      messages.map((message) => message.text),
      ['root', 'said 30s ago', 'reply'],
    );
    assert.deepEqual(
      calls.filter((call) => call.startsWith('replies')),
      [`replies ${CHANNEL} ${ts(50)}`],
    );
  });

  it('skips threads with no reply since the position', async () => {
    const root = said(50, 'root', { thread_ts: ts(50), latest_reply: ts(45) });
    const { slack, calls } = fakeSlack([root], 10);
    await collectSlackMissed(slack, CHANNEL, ts(48), 10, all);
    assert.deepEqual(
      calls.filter((call) => call.startsWith('replies')),
      [],
    );
  });

  it('adds the new replies of threads it was given, without reading them again', async () => {
    const root = said(30, 'root', { thread_ts: ts(30), latest_reply: ts(10) });
    const reply = said(10, 'reply', { thread_ts: ts(30) });
    const { slack, calls } = fakeSlack([root], 10, { [ts(30)]: [reply] });
    const given: ThreadRead = {
      root: ts(30),
      messages: [root, said(60, 'old', { thread_ts: ts(30) }), reply],
      complete: true,
      gone: false,
    };
    const { messages } = await collectSlackMissed(slack, CHANNEL, ts(50), 10, () => true, [given]);
    assert.deepEqual(
      messages.map((message) => message.text),
      ['root', 'reply'],
    );
    assert.deepEqual(calls, [`history ${CHANNEL} ${ts(50)}`]);
  });

  it('lists a reply also sent to the channel once', async () => {
    const root = said(50, 'root', { thread_ts: ts(50), latest_reply: ts(20) });
    const broadcast = said(20, 'both', { thread_ts: ts(50), subtype: 'thread_broadcast' });
    const { slack } = fakeSlack([root, broadcast], 10, { [ts(50)]: [broadcast] });
    const { messages } = await collectSlackMissed(slack, CHANNEL, ts(60), 10, all);
    assert.deepEqual(
      messages.map((message) => message.text),
      ['root', 'both'],
    );
  });
});

describe('readSlackThread', () => {
  it('reads every page of a thread, waiting its turn before each', async () => {
    const turns: string[] = [];
    const pages: HistoryPage[] = [
      { messages: [said(30, 'root')], nextCursor: 'two' },
      { messages: [said(20, 'reply')] },
    ];
    const slack: SlackHistory = {
      history: async () => ({ messages: [] }),
      replies: async (_channel, _root, _oldest, cursor) => {
        turns.push(`read ${cursor ?? 'first'}`);
        return pages[cursor ? 1 : 0];
      },
    };
    const read = await readSlackThread(slack, CHANNEL, ts(30), ts(100), async () => {
      turns.push('wait');
    });
    assert.deepEqual(turns, ['wait', 'read first', 'wait', 'read two']);
    assert.deepEqual(read, {
      root: ts(30),
      messages: [said(30, 'root'), said(20, 'reply')],
      complete: true,
      gone: false,
    });
  });

  it('says when it stopped before the end of a thread, or the thread is gone', async () => {
    const endless: SlackHistory = {
      history: async () => ({ messages: [] }),
      replies: async () => ({ messages: [], nextCursor: 'more' }),
    };
    assert.equal((await readSlackThread(endless, CHANNEL, ts(30), ts(100))).complete, false);
    const gone: SlackHistory = { ...endless, replies: async () => ({ messages: [], gone: true }) };
    assert.deepEqual(await readSlackThread(gone, CHANNEL, ts(30), ts(100)), {
      root: ts(30),
      messages: [],
      complete: true,
      gone: true,
    });
  });
});

describe('findSlackChanges', () => {
  const ROOT = ts(5000);
  const relayed = (secondsAgo: number, extra: Partial<RelayedMessage> = {}): RelayedMessage => ({
    room: ROOM,
    stanzaId: `s${secondsAgo}`,
    channel: CHANNEL,
    ts: ts(secondsAgo),
    ...(secondsAgo === 5000 ? {} : { threadTs: ROOT }),
    author: { user: 'U1' },
    ...extra,
  });
  const thread = (messages: HistoryMessage[], read: Partial<ThreadRead> = {}): ThreadRead => ({
    root: ROOT,
    messages,
    complete: true,
    gone: false,
    ...read,
  });
  const since = ts(100);
  const floor = ts(4000);

  it('finds relayed messages edited since the position', () => {
    const { edited } = findSlackChanges(
      thread([
        said(5000, 'root', { edited: { ts: ts(50) } }),
        said(3000, 'edited while down', { edited: { ts: ts(60) } }),
        said(2000, 'edited before', { edited: { ts: ts(200) } }),
        said(1000, 'never relayed', { edited: { ts: ts(60) } }),
      ]),
      [relayed(5000), relayed(3000), relayed(2000)],
      since,
      floor,
    );
    assert.deepEqual(
      edited.map((message) => message.text),
      ['root', 'edited while down'],
    );
  });

  it('finds relayed replies missing from a whole thread, and a root left as a tombstone', () => {
    const { deleted } = findSlackChanges(
      thread([said(5000, '', { subtype: 'tombstone' }), said(2000, 'still here')]),
      [relayed(5000), relayed(3000), relayed(2000), relayed(4500), relayed(1000, { author: undefined })],
      since,
      floor,
    );
    assert.deepEqual(
      deleted.map((message) => message.ts),
      [ts(5000), ts(3000)],
    );
  });

  it('only counts a missing reply as deleted when it read the whole thread', () => {
    const { deleted } = findSlackChanges(
      thread([said(5000, 'root')], { complete: false }),
      [relayed(3000)],
      since,
      floor,
    );
    assert.deepEqual(deleted, []);
  });

  it('does not take a root older than the thread window for deleted', () => {
    const { deleted } = findSlackChanges(thread([said(3000, 'reply')]), [relayed(5000), relayed(3000)], since, floor);
    assert.deepEqual(deleted, []);
  });

  it('finds every relayed message of a thread Slack no longer has', () => {
    const { deleted } = findSlackChanges(
      thread([], { gone: true }),
      [relayed(5000), relayed(3000), relayed(4500)],
      since,
      floor,
    );
    assert.equal(deleted.length, 3);
  });
});

describe('Pacer', () => {
  it('lets the first calls of a minute through, then waits until a minute after the oldest', async () => {
    let clock = 0;
    const waits: number[] = [];
    const pacer = new Pacer(
      2,
      () => clock,
      async (ms) => {
        waits.push(ms);
        clock += ms;
      },
    );
    await pacer.next();
    clock = 10_000;
    await pacer.next();
    await pacer.next();
    assert.deepEqual(waits, [50_000]);
    await pacer.next();
    assert.deepEqual(waits, [50_000, 10_000]);
  });
});

describe('collectRoomMissed', () => {
  const history = Array.from({ length: 10 }, (_, index) => archived(index + 1));
  const start = new Date(0);

  it('returns the messages after the last known one, oldest first', async () => {
    const { archive } = fakeArchive(history);
    const { messages } = await collectRoomMissed(archive, ROOM, 's4', start, 100, all);
    assert.deepEqual(
      messages.map((message) => message.stanzaId),
      ['s5', 's6', 's7', 's8', 's9', 's10'],
    );
  });

  it('pages back from the newest message and stops at the last known one', async () => {
    const { archive, requests } = fakeArchive(history);
    await collectRoomMissed(archive, ROOM, 's6', start, 100, all);
    assert.deepEqual(
      requests.map((request) => request.before),
      ['', 's8'],
    );
    assert.equal(requests[0].max, ARCHIVE_PAGE_SIZE);
  });

  it('goes back to the start of the range when the last known message is gone', async () => {
    const { archive } = fakeArchive(history);
    const { messages } = await collectRoomMissed(archive, ROOM, 'expired', history[7].sentAt, 100, all);
    assert.deepEqual(
      messages.map((message) => message.stanzaId),
      ['s8', 's9', 's10'],
    );
  });

  it('keeps the newest messages when more were missed than the limit', async () => {
    const { archive, requests } = fakeArchive(history);
    const { messages, dropped } = await collectRoomMissed(archive, ROOM, undefined, start, 2, all);
    assert.deepEqual(
      messages.map((message) => message.stanzaId),
      ['s9', 's10'],
    );
    assert.equal(dropped, 1);
    assert.equal(requests.length, 1);
  });

  it('does not count unwanted messages against the limit', async () => {
    const mixed = [archived(1), archived(2, null), archived(3, null), archived(4)];
    const { archive } = fakeArchive(mixed, 10);
    const wanted = (message: ArchivedRoomMessage) => !!message.message;
    const { messages, dropped } = await collectRoomMissed(archive, ROOM, undefined, start, 2, wanted);
    assert.equal(messages.length, 4);
    assert.equal(dropped, 0);
  });
});

describe('archiveRange', () => {
  const floor = new Date('2026-11-30T12:00:00Z');

  it('starts after the last known message, within the age limit', () => {
    assert.deepEqual(archiveRange({ stanzaId: 's1' }, floor), { start: floor, after: 's1' });
  });

  it('starts when the bridge started watching the room, within the age limit', () => {
    const since = '2026-12-01T00:00:00.000Z';
    assert.deepEqual(archiveRange({ since }, floor), { start: new Date(since) });
    assert.deepEqual(archiveRange({ since: '2026-01-01T00:00:00.000Z' }, floor), { start: floor });
  });
});

type Relayed = { side: 'slack' | 'room'; text: string; sentAt?: Date };

const deferred = () => {
  let resolve: () => void = () => {};
  const promise = new Promise<void>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
};

const settle = () => new Promise((resolve) => setImmediate(resolve));

const setUp = ({
  state = emptyPositionState(),
  slackMessages = [] as HistoryMessage[],
  roomMessages = [] as ArchivedRoomMessage[],
  maxMessages = 100,
  failSlack = false,
  threadAgeMs = 7 * DAY_SECONDS * 1000,
  replies = {} as Record<string, HistoryMessage[]>,
} = {}) => {
  const relayed: Relayed[] = [];
  const changes: CaughtUpChange[] = [];
  const logs: string[] = [];
  const warnings: string[] = [];
  const messageIds = new MessageIds(emptyMessageIdState(), async () => {});
  const positions = new Positions(state, async () => {});
  const options = { failSlack };
  const { slack, calls } = fakeSlack(slackMessages, 10, replies);
  const { archive } = fakeArchive(roomMessages, 10);
  const deps: CatchUpDeps = {
    bridges: {
      activeChannels: () => [CHANNEL],
      roomFor: (channel) => (channel === CHANNEL ? ROOM : undefined),
      channelFor: (room) => (room === ROOM ? CHANNEL : undefined),
    },
    positions,
    messageIds,
    own: { userId: 'U0SLACKJAW', botId: 'B0SLACKJAW' },
    slack,
    archive,
    relaySlack: async (message: SlackMessage, sentAt: Date) => {
      if (options.failSlack) {
        throw new Error('XMPP is down');
      }
      relayed.push({ side: 'slack', text: message.text ?? '', sentAt });
    },
    relaySlackChange: async (change) => {
      changes.push(change);
    },
    relayRoom: async (message: RoomMessage, sentAt: Date) => {
      relayed.push({ side: 'room', text: message.body, sentAt });
    },
    limits: { maxAgeMs: 24 * 3_600_000, maxMessages, threadAgeMs },
    logger: {
      ...silent,
      info: (message: unknown) => logs.push(String(message)),
      warn: (message: unknown) => warnings.push(String(message)),
    },
    now: () => NOW,
    pacer: new Pacer(1000),
  };
  const catchUp = new CatchUp(deps);
  const liveSlack = (message: SlackMessage) =>
    catchUp.slackLive(message, async () => {
      if (options.failSlack) {
        throw new Error('XMPP is down');
      }
      relayed.push({ side: 'slack', text: message.text ?? '' });
    });
  const liveRoom = (message: RoomMessage) =>
    catchUp.roomLive(message, async () => {
      relayed.push({ side: 'room', text: message.body });
    });
  return {
    catchUp,
    relayed,
    changes,
    calls,
    positions,
    messageIds,
    state,
    logs,
    warnings,
    options,
    liveSlack,
    liveRoom,
  };
};

const known = (slackTs: string, stanzaId: string): PositionState => ({
  version: 1,
  bridges: { [CHANNEL]: { room: ROOM, slackTs, roomPosition: { stanzaId } } },
});

describe('CatchUp', () => {
  it('starts watching a bridge it has no position for, without relaying old messages', async () => {
    const { catchUp, relayed, state } = setUp({ slackMessages: [said(30)], roomMessages: [archived(1)] });
    catchUp.reconnected('slack');
    catchUp.reconnected('room');
    await settle();
    assert.deepEqual(relayed, []);
    assert.deepEqual(state.bridges[CHANNEL], {
      room: ROOM,
      slackTs: `${NOW_SECONDS}.000000`,
      roomPosition: { since: NOW.toISOString() },
    });
  });

  it('relays missed Slack messages oldest first, with their original time', async () => {
    const { catchUp, relayed, state, logs } = setUp({
      state: known(ts(100), 's0'),
      slackMessages: [
        said(120, 'already seen'),
        said(50, 'first'),
        said(40, 'own echo', { bot_id: 'B0SLACKJAW' }),
        said(30, 'second'),
      ],
    });
    catchUp.reconnected('slack');
    await settle();
    assert.deepEqual(relayed, [
      { side: 'slack', text: 'first', sentAt: new Date((NOW_SECONDS - 50) * 1000) },
      { side: 'slack', text: 'second', sentAt: new Date((NOW_SECONDS - 30) * 1000) },
    ]);
    assert.equal(state.bridges[CHANNEL].slackTs, ts(30));
    assert.deepEqual(logs, [`Caught up 2 Slack messages from ${CHANNEL} to ${ROOM}`]);
  });

  it('relays missed room messages oldest first, with their original time', async () => {
    const { catchUp, relayed, state } = setUp({
      state: known(ts(100), 's2'),
      roomMessages: [archived(1), archived(2), archived(3), archived(4, null), archived(5)],
    });
    catchUp.reconnected('room');
    await settle();
    assert.deepEqual(relayed, [
      { side: 'room', text: 'room 3', sentAt: archived(3).sentAt },
      { side: 'room', text: 'room 5', sentAt: archived(5).sentAt },
    ]);
    assert.deepEqual(state.bridges[CHANNEL].roomPosition, { stanzaId: 's5' });
  });

  it('skips messages the ID map says were already relayed', async () => {
    const { catchUp, relayed, messageIds } = setUp({
      state: known(ts(100), 's0'),
      slackMessages: [said(50, 'relayed'), said(40, 'missed')],
      roomMessages: [archived(1), archived(2)],
    });
    await messageIds.record({ room: ROOM, stanzaId: 'x', channel: CHANNEL, ts: ts(50) });
    await messageIds.record({ room: ROOM, stanzaId: 's1', channel: CHANNEL, ts: '1.000000' });
    catchUp.reconnected('slack');
    catchUp.reconnected('room');
    await settle();
    assert.deepEqual(
      relayed.map((message) => message.text),
      ['missed', 'room 2'],
    );
  });

  it('only goes back as far as the age limit', async () => {
    const day = 24 * 3600;
    const { catchUp, relayed } = setUp({
      state: known(ts(3 * day), 's0'),
      slackMessages: [said(2 * day, 'too old'), said(60, 'recent')],
    });
    catchUp.reconnected('slack');
    await settle();
    assert.deepEqual(
      relayed.map((message) => message.text),
      ['recent'],
    );
  });

  it('relays only the newest messages when too many were missed', async () => {
    const { catchUp, relayed } = setUp({
      state: known(ts(100), 's0'),
      slackMessages: [said(50, 'a'), said(40, 'b'), said(30, 'c')],
      maxMessages: 2,
    });
    catchUp.reconnected('slack');
    await settle();
    assert.deepEqual(
      relayed.map((message) => message.text),
      ['b', 'c'],
    );
  });

  it('holds live messages until the catch-up is done, then skips the ones it relayed', async () => {
    const { catchUp, relayed, liveSlack } = setUp({
      state: known(ts(100), 's0'),
      slackMessages: [said(50, 'missed'), said(10, 'live')],
    });
    const rejoined = deferred();
    catchUp.reconnected('slack', rejoined.promise);
    const live = liveSlack(said(10, 'live'));
    const later = liveSlack(said(5, 'later'));
    await settle();
    assert.deepEqual(relayed, []);
    rejoined.resolve();
    await Promise.all([live, later]);
    assert.deepEqual(
      relayed.map((message) => message.text),
      ['missed', 'live', 'later'],
    );
  });

  it('does not relay a live message twice', async () => {
    const { relayed, liveSlack, liveRoom } = setUp({ state: known(ts(100), 's0') });
    const message = said(10, 'once');
    await liveSlack(message);
    await liveSlack(message);
    const roomMessage = archived(7).message as RoomMessage;
    await liveRoom(roomMessage);
    await liveRoom(roomMessage);
    assert.deepEqual(
      relayed.map((relayedMessage) => relayedMessage.text),
      ['once', 'room 7'],
    );
  });

  it('moves the positions forward with live messages, including ones it does not relay', async () => {
    const { catchUp, state, liveSlack } = setUp({ state: known(ts(100), 's0') });
    await liveSlack(said(10, 'hi'));
    catchUp.roomUnrelayed(ROOM, 's9');
    await settle();
    assert.equal(state.bridges[CHANNEL].slackTs, ts(10));
    assert.deepEqual(state.bridges[CHANNEL].roomPosition, { stanzaId: 's9' });
  });

  it('keeps the Slack position at the last message relayed while XMPP was failing', async () => {
    const { catchUp, relayed, state, options, liveSlack } = setUp({
      state: known(ts(100), 's0'),
      slackMessages: [said(50, 'failed'), said(40, 'after')],
    });
    options.failSlack = true;
    await assert.rejects(liveSlack(said(50, 'failed')));
    options.failSlack = false;
    await liveSlack(said(40, 'after'));
    assert.equal(state.bridges[CHANNEL].slackTs, ts(100));
    catchUp.reconnected('room');
    await settle();
    assert.deepEqual(
      relayed.map((message) => message.text),
      ['after', 'failed'],
    );
    assert.equal(state.bridges[CHANNEL].slackTs, ts(40));
  });

  it('catches up once when both sides reconnect before it starts', async () => {
    const { catchUp, relayed } = setUp({
      state: known(ts(100), 's0'),
      slackMessages: [said(50, 'slack')],
      roomMessages: [archived(1)],
    });
    const rejoined = deferred();
    catchUp.reconnected('room', rejoined.promise);
    catchUp.reconnected('slack');
    rejoined.resolve();
    await settle();
    await settle();
    assert.deepEqual(
      relayed.map((message) => message.text),
      ['slack', 'room 1'],
    );
  });

  it('does nothing when the message limit is 0', async () => {
    const { catchUp, relayed } = setUp({ state: known(ts(100), 's0'), slackMessages: [said(50)], maxMessages: 0 });
    catchUp.reconnected('slack');
    await settle();
    assert.deepEqual(relayed, []);
  });

  it('relays replies missed in a thread that was active before it went down', async () => {
    const root = said(7200, 'root', { thread_ts: ts(7200) });
    const { catchUp, relayed, messageIds, state } = setUp({
      state: known(ts(100), 's0'),
      slackMessages: [root],
      replies: {
        [ts(7200)]: [
          said(3600, 'relayed reply', { thread_ts: ts(7200) }),
          said(50, 'missed reply', { thread_ts: ts(7200) }),
        ],
      },
    });
    await messageIds.record({ room: ROOM, stanzaId: 'r1', channel: CHANNEL, ts: ts(3600), threadTs: ts(7200) });
    catchUp.reconnected('slack');
    await settle();
    assert.deepEqual(
      relayed.map((message) => message.text),
      ['missed reply'],
    );
    assert.equal(state.bridges[CHANNEL].slackTs, ts(50));
  });

  it('relays edits and deletes in active threads made while it was down, once', async () => {
    const thread = { thread_ts: ts(7200) };
    const { catchUp, changes, messageIds, state, logs } = setUp({
      state: known(ts(100), 's0'),
      slackMessages: [said(7200, 'root', thread)],
      replies: {
        [ts(7200)]: [
          said(3600, 'edited while down', { ...thread, edited: { ts: ts(60) } }),
          said(1800, 'edited before', { ...thread, edited: { ts: ts(1000) } }),
        ],
      },
    });
    for (const [stanzaId, secondsAgo, extra] of [
      ['r1', 3600, { author: { user: 'U1' } }],
      ['r2', 3000, { author: { user: 'U2' } }],
      ['r3', 1800, { author: { user: 'U1' } }],
      ['x1', 2400, { sender: 'ann' }],
    ] as const) {
      await messageIds.record({
        room: ROOM,
        stanzaId,
        channel: CHANNEL,
        ts: ts(secondsAgo),
        threadTs: ts(7200),
        ...extra,
      });
    }
    catchUp.reconnected('slack');
    await settle();
    const summary = (change: CaughtUpChange) =>
      change.subtype === 'message_changed'
        ? `edit ${change.message.text}`
        : `delete ${change.deleted_ts} by ${change.previous_message.user}`;
    assert.deepEqual(changes.map(summary), ['edit edited while down', `delete ${ts(3000)} by U2`]);
    assert.equal(state.bridges[CHANNEL].slackTs, ts(60));
    assert.deepEqual(logs, [`Caught up 2 Slack edits and deletes from ${CHANNEL} to ${ROOM}`]);
    await messageIds.forgetSlack(CHANNEL, ts(3000));
    changes.length = 0;
    catchUp.reconnected('slack');
    await settle();
    assert.deepEqual(changes, []);
  });

  it('reads only the most recently active threads, and says which it skipped', async () => {
    const { catchUp, calls, messageIds, warnings } = setUp({ state: known(ts(100), 's0') });
    for (let n = 0; n < MAX_ACTIVE_THREADS + 2; n++) {
      await messageIds.record({
        room: ROOM,
        stanzaId: `r${n}`,
        channel: CHANNEL,
        ts: ts(3000 - n),
        threadTs: ts(9000 + n),
      });
    }
    catchUp.reconnected('slack');
    await settle();
    assert.equal(calls.filter((call) => call.startsWith('replies')).length, MAX_ACTIVE_THREADS);
    assert.ok(!calls.includes(`replies ${CHANNEL} ${ts(9000)}`));
    assert.deepEqual(warnings, [
      `Skipped catching up 2 less recently active threads in ${CHANNEL}: ${ts(9001)}, ${ts(9000)}`,
    ]);
  });

  it('skips threads with nothing relayed within the thread window, and all threads when it is 0', async () => {
    const quiet = setUp({ state: known(ts(100), 's0') });
    await quiet.messageIds.record({
      room: ROOM,
      stanzaId: 'r1',
      channel: CHANNEL,
      ts: ts(8 * DAY_SECONDS),
      threadTs: ts(9 * DAY_SECONDS),
    });
    quiet.catchUp.reconnected('slack');
    await settle();
    assert.deepEqual(quiet.calls, [`history ${CHANNEL} ${ts(100)}`]);
    const off = setUp({ state: known(ts(100), 's0'), threadAgeMs: 0 });
    await off.messageIds.record({ room: ROOM, stanzaId: 'r1', channel: CHANNEL, ts: ts(3600), threadTs: ts(7200) });
    off.catchUp.reconnected('slack');
    await settle();
    assert.deepEqual(off.calls, [`history ${CHANNEL} ${ts(100)}`]);
  });

  it('ignores messages from channels and rooms without a bridge', async () => {
    const { catchUp, relayed } = setUp();
    await catchUp.slackLive({ channel: 'C9', ts: ts(1), user: 'U1', text: 'hi' }, async () => {
      relayed.push({ side: 'slack', text: 'hi' });
    });
    await catchUp.roomLive({ room: 'other@muc.example.org', nick: 'a', body: 'hi', mentions: [] }, async () => {
      relayed.push({ side: 'room', text: 'hi' });
    });
    assert.deepEqual(relayed, []);
  });
});
