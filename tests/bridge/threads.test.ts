import assert from 'node:assert';
import { describe, it } from 'node:test';
import { xml } from '@xmpp/component';
import type { RelayedMessage } from '../../bridge/message-ids.js';
import { groupchatMessage } from '../../bridge/muc-stanzas.js';
import {
  FALLBACKS,
  REPLIES,
  readReply,
  readThread,
  replyQuote,
  rootInSlack,
  rootOfReply,
  slackThreadFor,
  ThreadRoots,
  threadElement,
  threadOf,
  withoutRanges,
  withReply,
} from '../../bridge/threads.js';

const ROOM = 'general@muc.example.org';
const ROOT_TS = '1700000000.000100';
const REPLY_TS = '1700000000.000300';

describe('Slack threads', () => {
  it('gives a top-level message its own ts as its thread, and a reply its root', () => {
    assert.equal(threadOf({ ts: ROOT_TS }), ROOT_TS);
    assert.equal(threadOf({ ts: REPLY_TS, thread_ts: ROOT_TS }), ROOT_TS);
  });

  it('only counts a message with another message as thread root as a reply', () => {
    assert.equal(rootOfReply({ ts: ROOT_TS }), undefined);
    assert.equal(rootOfReply({ ts: ROOT_TS, thread_ts: ROOT_TS }), undefined);
    assert.equal(rootOfReply({ ts: REPLY_TS, thread_ts: ROOT_TS }), ROOT_TS);
  });

  it('puts the thread in the message', () => {
    const message = groupchatMessage('zach@user.example.org/slackjaw', ROOM, 'hi', [], 'abc', [threadElement(ROOT_TS)]);
    assert.equal(message.getChildText('thread'), ROOT_TS);
  });
});

describe('replyQuote', () => {
  it('quotes the first line of the root with its author', () => {
    assert.equal(replyQuote({ nick: 'Alice', text: '\n lunch?  \nor not' }), '> Alice: lunch?\n');
  });

  it('quotes the first line of the root that is not itself a quote', () => {
    assert.equal(replyQuote({ nick: 'Alice', text: '> Bob: earlier\nhuh' }), '> Alice: huh\n');
    assert.equal(replyQuote({ nick: 'Alice', text: '> only a quote' }), '> Alice: > only a quote\n');
  });

  it('cuts a long root short', () => {
    const text = `${'a'.repeat(58)} 🎉🎉 more`;
    assert.equal(replyQuote({ nick: 'Alice', text }), `> Alice: ${'a'.repeat(58)} 🎉…\n`);
  });
});

describe('withReply', () => {
  it('adds the quote, the reply and its fallback, in code points', () => {
    const reply = withReply(
      { body: 'yes @Bob', mentions: [{ begin: 4, end: 8, jid: 'bob@example.org' }], extra: [threadElement(ROOT_TS)] },
      { to: `${ROOM}/Alice 🎉`, id: 'root-id', root: { nick: 'Alice 🎉', text: 'lunch? 🍕' } },
    );
    const quote = '> Alice 🎉: lunch? 🍕\n';
    assert.equal(reply.body, `${quote}yes @Bob`);
    const quoteLength = Array.from(quote).length;
    assert.deepEqual(reply.mentions, [{ begin: quoteLength + 4, end: quoteLength + 8, jid: 'bob@example.org' }]);
    assert.deepEqual(
      reply.extra.map((element) => element.name),
      ['thread', 'reply', 'fallback'],
    );
    assert.deepEqual(reply.extra[1]?.attrs, { xmlns: REPLIES, to: `${ROOM}/Alice 🎉`, id: 'root-id' });
    assert.deepEqual(reply.extra[2]?.getChild('body')?.attrs, { start: '0', end: String(quoteLength) });
  });
});

const fallback = (...bodies: Record<string, string>[]) =>
  xml('fallback', { xmlns: FALLBACKS, for: REPLIES }, ...bodies.map((attrs) => xml('body', attrs)));

describe('readThread and readReply', () => {
  it('reads the thread', () => {
    assert.equal(readThread(xml('message', {}, xml('thread', {}, ` ${ROOT_TS} `))), ROOT_TS);
    assert.equal(readThread(xml('message', {}, xml('thread', {}, ''))), undefined);
    assert.equal(readThread(xml('message', {})), undefined);
  });

  it('reads the reply target and the fallback of the reply only', () => {
    const message = xml(
      'message',
      {},
      xml('reply', { xmlns: REPLIES, to: `${ROOM}/Alice`, id: 'root-id' }),
      fallback({ start: '0', end: '9' }),
      xml('fallback', { xmlns: FALLBACKS, for: 'urn:xmpp:other:0' }, xml('body', { start: '9', end: '12' })),
    );
    assert.deepEqual(readReply(message, '> A: hi\nyes'), { id: 'root-id', fallback: [{ start: 0, end: 9 }] });
  });

  it('drops fallback ranges outside the body', () => {
    const message = xml(
      'message',
      {},
      xml('reply', { xmlns: REPLIES, id: 'root-id' }),
      fallback({ start: '0', end: '99' }, { start: '3', end: '1' }, { start: 'x', end: '2' }),
    );
    assert.deepEqual(readReply(message, 'short'), { id: 'root-id', fallback: [] });
  });

  it('counts a fallback body without offsets as the whole body', () => {
    const message = xml('message', {}, xml('reply', { xmlns: REPLIES, id: 'root-id' }), fallback({}));
    assert.deepEqual(readReply(message, 'hi 🎉')?.fallback, [{ start: 0, end: 4 }]);
  });

  it('reads no reply without a target ID', () => {
    assert.equal(readReply(xml('message', {}, xml('reply', { xmlns: REPLIES })), 'hi'), undefined);
    assert.equal(readReply(xml('message', {}), 'hi'), undefined);
  });
});

describe('withoutRanges', () => {
  it('removes the ranges in code points and moves mentions back', () => {
    const body = '> 🎉 A: hi\nask @Bob';
    const quoteLength = Array.from('> 🎉 A: hi\n').length;
    assert.deepEqual(
      withoutRanges(
        body,
        [
          { begin: 2, end: 3, jid: 'party@example.org' },
          { begin: quoteLength + 4, end: quoteLength + 8, jid: 'bob@example.org' },
        ],
        [{ start: 0, end: quoteLength }],
      ),
      { body: 'ask @Bob', mentions: [{ begin: 4, end: 8, jid: 'bob@example.org' }] },
    );
  });

  it('keeps everything when nothing would be left', () => {
    const mentions = [{ begin: 0, end: 2, jid: 'a@example.org' }];
    assert.deepEqual(withoutRanges('hi', mentions, [{ start: 0, end: 2 }]), { body: 'hi', mentions });
  });
});

const pair = (stanzaId: string, ts: string, threadTs?: string, channel = 'C1'): RelayedMessage => ({
  room: ROOM,
  stanzaId,
  channel,
  ts,
  ...(threadTs ? { threadTs } : {}),
});

const lookup = (pairs: RelayedMessage[], slackRoots: Record<string, string> = {}) => {
  const asked: string[] = [];
  return {
    asked,
    messageIds: {
      bySlack: (channel: string, ts: string) => pairs.find((known) => known.channel === channel && known.ts === ts),
      byStanzaId: (room: string, stanzaId: string) =>
        pairs.find((known) => known.room === room && known.stanzaId === stanzaId),
      byOriginId: (room: string, originId: string) =>
        pairs.find((known) => known.room === room && known.originId === originId),
    },
    rootInSlack: async (_channel: string, ts: string) => {
      asked.push(ts);
      if (!(ts in slackRoots)) {
        throw new Error('thread_not_found');
      }
      return slackRoots[ts];
    },
  };
};

const QUOTED = '> Alice: lunch?\nyes';
const QUOTE = { start: 0, end: 16 };

describe('slackThreadFor', () => {
  it('posts a reply to a bridged top-level message in its thread, without the quote', async () => {
    const result = await slackThreadFor(
      { room: ROOM, body: QUOTED, mentions: [], reply: { id: 'root-id', fallback: [QUOTE] } },
      'C1',
      lookup([pair('root-id', ROOT_TS)]),
    );
    assert.deepEqual(result, { threadTs: ROOT_TS, body: 'yes', mentions: [] });
  });

  it('posts a reply to a thread reply in the same thread', async () => {
    const result = await slackThreadFor(
      { room: ROOM, body: QUOTED, mentions: [], reply: { id: 'reply-id', fallback: [QUOTE] } },
      'C1',
      lookup([pair('reply-id', REPLY_TS, ROOT_TS)]),
    );
    assert.equal(result.threadTs, ROOT_TS);
  });

  it('keeps the quote of a reply to an unknown message, and posts it to the channel', async () => {
    const result = await slackThreadFor(
      { room: ROOM, body: QUOTED, mentions: [], reply: { id: 'unknown', fallback: [QUOTE] } },
      'C1',
      lookup([pair('root-id', ROOT_TS)]),
    );
    assert.deepEqual(result, { body: QUOTED, mentions: [] });
  });

  it('keeps the quote of a reply to a message of another channel', async () => {
    const result = await slackThreadFor(
      { room: ROOM, body: QUOTED, mentions: [], reply: { id: 'root-id', fallback: [QUOTE] } },
      'C1',
      lookup([pair('root-id', ROOT_TS, undefined, 'C2')]),
    );
    assert.deepEqual(result, { body: QUOTED, mentions: [] });
  });

  it('follows the thread of a reply to an unknown message', async () => {
    const result = await slackThreadFor(
      { room: ROOM, body: QUOTED, mentions: [], thread: ROOT_TS, reply: { id: 'unknown', fallback: [QUOTE] } },
      'C1',
      lookup([pair('root-id', ROOT_TS)]),
    );
    assert.deepEqual(result, { threadTs: ROOT_TS, body: QUOTED, mentions: [] });
  });

  it('posts a message whose thread is a bridged message in its thread', async () => {
    const known = lookup([pair('root-id', ROOT_TS), pair('reply-id', REPLY_TS, ROOT_TS)]);
    const body = { room: ROOM, body: 'yes', mentions: [] };
    assert.equal((await slackThreadFor({ ...body, thread: ROOT_TS }, 'C1', known)).threadTs, ROOT_TS);
    assert.equal((await slackThreadFor({ ...body, thread: REPLY_TS }, 'C1', known)).threadTs, ROOT_TS);
    assert.deepEqual(known.asked, []);
  });

  it('posts in the thread of the part of a split message that the thread started on', async () => {
    const PART_TS = '1700000000.000300';
    const known = lookup([pair('root-id', ROOT_TS)]);
    known.messageIds.bySlack = (channel, ts) =>
      channel === 'C1' && (ts === ROOT_TS || ts === PART_TS) ? pair('root-id', ROOT_TS) : undefined;
    const body = { room: ROOM, body: 'yes', mentions: [] };
    assert.equal((await slackThreadFor({ ...body, thread: PART_TS }, 'C1', known)).threadTs, PART_TS);
  });

  it('asks Slack about a thread that looks like a ts it does not know', async () => {
    const known = lookup([], { [REPLY_TS]: ROOT_TS });
    const body = { room: ROOM, body: 'yes', mentions: [] };
    assert.equal((await slackThreadFor({ ...body, thread: REPLY_TS }, 'C1', known)).threadTs, ROOT_TS);
    assert.equal((await slackThreadFor({ ...body, thread: '1600000000.000100' }, 'C1', known)).threadTs, undefined);
    assert.equal((await slackThreadFor({ ...body, thread: 'a1b2-c3' }, 'C1', known)).threadTs, undefined);
    assert.deepEqual(known.asked, [REPLY_TS, '1600000000.000100']);
  });

  it('posts a message whose thread is a bridged message’s XMPP id in that message’s thread', async () => {
    const known = lookup([
      { ...pair('root-stanza', ROOT_TS), originId: 'root-origin' },
      { ...pair('reply-stanza', REPLY_TS, ROOT_TS), originId: 'reply-origin' },
    ]);
    const body = { room: ROOM, body: 'yes', mentions: [] };
    for (const thread of ['root-stanza', 'root-origin', 'reply-stanza', 'reply-origin']) {
      assert.equal((await slackThreadFor({ ...body, thread }, 'C1', known)).threadTs, ROOT_TS, thread);
    }
    assert.deepEqual(known.asked, []);
  });

  it('prefers a reply, then a Slack ts, to a thread that names an XMPP id', async () => {
    const OTHER_TS = '1700000000.000900';
    const known = lookup([pair('root-id', ROOT_TS), pair(OTHER_TS, REPLY_TS), pair('other', OTHER_TS)]);
    const body = { room: ROOM, body: QUOTED, mentions: [] };
    const reply = { id: 'root-id', fallback: [QUOTE] };
    assert.equal((await slackThreadFor({ ...body, thread: 'other', reply }, 'C1', known)).threadTs, ROOT_TS);
    assert.equal((await slackThreadFor({ ...body, thread: OTHER_TS }, 'C1', known)).threadTs, OTHER_TS);
  });

  it('falls back to an XMPP id when a ts-like thread is unknown to Slack', async () => {
    const ID_LIKE_TS = '1600000000.000100';
    const known = lookup([pair(ID_LIKE_TS, ROOT_TS)]);
    const result = await slackThreadFor({ room: ROOM, body: 'yes', mentions: [], thread: ID_LIKE_TS }, 'C1', known);
    assert.equal(result.threadTs, ROOT_TS);
  });

  it('keeps a thread naming an XMPP id of another room or channel at the top level', async () => {
    const known = lookup([pair('root-id', ROOT_TS, undefined, 'C2'), { ...pair('elsewhere', ROOT_TS), room: 'x@y' }]);
    const body = { room: ROOM, body: 'yes', mentions: [] };
    assert.equal((await slackThreadFor({ ...body, thread: 'root-id' }, 'C1', known)).threadTs, undefined);
    assert.equal((await slackThreadFor({ ...body, thread: 'elsewhere' }, 'C1', known)).threadTs, undefined);
  });

  it('posts a message without thread or reply to the channel', async () => {
    const result = await slackThreadFor({ room: ROOM, body: 'yes', mentions: [] }, 'C1', lookup([]));
    assert.deepEqual(result, { body: 'yes', mentions: [] });
  });
});

describe('ThreadRoots', () => {
  it('fetches a root once, then remembers it', async () => {
    const roots = new ThreadRoots();
    let fetches = 0;
    const fetch = async () => {
      fetches++;
      return { nick: 'Alice', text: 'lunch?' };
    };
    await roots.find('C1', ROOT_TS, fetch);
    assert.deepEqual(await roots.find('C1', ROOT_TS, fetch), { nick: 'Alice', text: 'lunch?' });
    assert.equal(fetches, 1);
  });

  it('forgets the oldest roots past its limit', async () => {
    const roots = new ThreadRoots(2);
    roots.remember('C1', '1', { nick: 'A', text: 'one' });
    roots.remember('C1', '2', { nick: 'B', text: 'two' });
    roots.remember('C1', '1', { nick: 'A', text: 'one' });
    roots.remember('C1', '3', { nick: 'C', text: 'three' });
    const missing = async () => undefined;
    assert.equal((await roots.find('C1', '1', missing))?.text, 'one');
    assert.equal(await roots.find('C1', '2', missing), undefined);
    assert.equal((await roots.find('C1', '3', missing))?.text, 'three');
  });
});

describe('rootInSlack', () => {
  const client = (messages: { ts?: string; thread_ts?: string }[]) => ({
    conversations: { replies: async () => ({ messages }) },
  });

  it('gives the root of the thread a message is in, or the message itself', async () => {
    assert.equal(await rootInSlack(client([{ ts: ROOT_TS, thread_ts: ROOT_TS }]))('C1', REPLY_TS), ROOT_TS);
    assert.equal(await rootInSlack(client([{ ts: ROOT_TS }]))('C1', ROOT_TS), ROOT_TS);
    assert.equal(await rootInSlack(client([]))('C1', ROOT_TS), undefined);
  });
});
