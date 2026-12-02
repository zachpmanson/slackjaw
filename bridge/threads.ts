import { xml } from '@xmpp/component';
import type { Element } from '@xmpp/xml';
import type { XmppMention } from './mentions.js';
import type { MessageIds } from './message-ids.js';

export const REPLIES = 'urn:xmpp:reply:0';
export const FALLBACKS = 'urn:xmpp:fallback:0';

const QUOTED_CHARACTERS = 60;
const KNOWN_ROOTS = 1000;
const SLACK_TS = /^\d+\.\d+$/;

export type ThreadRoot = { nick: string; text: string };

export type Range = { start: number; end: number };

export type RoomReply = { id: string; fallback: Range[] };

export type ThreadedText = { body: string; mentions: XmppMention[]; extra: Element[] };

const codePoints = (text: string): string[] => Array.from(text);

export const threadOf = (message: { ts?: string; thread_ts?: string }): string | undefined =>
  message.thread_ts ?? message.ts;

export const rootOfReply = (message: { ts?: string; thread_ts?: string }): string | undefined =>
  message.thread_ts && message.thread_ts !== message.ts ? message.thread_ts : undefined;

export const threadElement = (thread: string): Element => xml('thread', {}, thread);

export const replyQuote = (root: ThreadRoot): string => {
  const lines = root.text
    .split('\n')
    .map((text) => text.trim())
    .filter((text) => text);
  const line = lines.find((text) => !text.startsWith('>')) ?? lines[0] ?? '';
  const characters = codePoints(line);
  const start =
    characters.length > QUOTED_CHARACTERS ? `${characters.slice(0, QUOTED_CHARACTERS).join('').trimEnd()}…` : line;
  return `> ${root.nick}: ${start}\n`;
};

export const withReply = (text: ThreadedText, reply: { to: string; id: string; root: ThreadRoot }): ThreadedText => {
  const quote = replyQuote(reply.root);
  const shift = codePoints(quote).length;
  return {
    body: `${quote}${text.body}`,
    mentions: text.mentions.map(({ begin, end, jid }) => ({ begin: begin + shift, end: end + shift, jid })),
    extra: [
      ...text.extra,
      xml('reply', { xmlns: REPLIES, to: reply.to, id: reply.id }),
      xml('fallback', { xmlns: FALLBACKS, for: REPLIES }, xml('body', { start: '0', end: String(shift) })),
    ],
  };
};

export const readThread = (stanza: Element): string | undefined => stanza.getChildText('thread')?.trim() || undefined;

const readRange = (body: Element, length: number): Range | undefined => {
  if (body.attrs.start === undefined && body.attrs.end === undefined) {
    return { start: 0, end: length };
  }
  const start = Number(body.attrs.start);
  const end = Number(body.attrs.end);
  return Number.isInteger(start) && Number.isInteger(end) && start >= 0 && start < end && end <= length
    ? { start, end }
    : undefined;
};

export const readReply = (stanza: Element, body: string): RoomReply | undefined => {
  const id = stanza.getChild('reply', REPLIES)?.attrs.id;
  if (!id) {
    return undefined;
  }
  const length = codePoints(body).length;
  const fallback = stanza
    .getChildren('fallback', FALLBACKS)
    .filter((element) => element.attrs.for === REPLIES)
    .flatMap((element) => element.getChildren('body'))
    .map((element) => readRange(element, length))
    .filter((range): range is Range => !!range);
  return { id: String(id), fallback };
};

export const withoutRanges = (
  body: string,
  mentions: XmppMention[],
  ranges: Range[],
): { body: string; mentions: XmppMention[] } => {
  const removed = (position: number) => ranges.some(({ start, end }) => position >= start && position < end);
  const removedBefore = (position: number) =>
    ranges.reduce((total, { start, end }) => total + Math.max(0, Math.min(end, position) - start), 0);
  const kept = codePoints(body)
    .filter((_, position) => !removed(position))
    .join('');
  if (!kept.trim()) {
    return { body, mentions };
  }
  return {
    body: kept,
    mentions: mentions
      .filter(({ begin, end }) => !ranges.some((range) => begin < range.end && range.start < end))
      .map(({ begin, end, jid }) => ({ begin: begin - removedBefore(begin), end: end - removedBefore(end), jid })),
  };
};

export type SlackThreadLookup = {
  messageIds: Pick<MessageIds, 'bySlack' | 'byStanzaId' | 'byOriginId'>;
  rootInSlack: (channel: string, ts: string) => Promise<string | undefined>;
};

export type ThreadedRoomMessage = {
  room: string;
  body: string;
  mentions: XmppMention[];
  thread?: string;
  reply?: RoomReply;
};

export const slackThreadFor = async (
  message: ThreadedRoomMessage,
  channel: string,
  { messageIds, rootInSlack }: SlackThreadLookup,
): Promise<{ threadTs?: string; body: string; mentions: XmppMention[] }> => {
  const replied = message.reply && messageIds.byStanzaId(message.room, message.reply.id);
  if (message.reply && replied && replied.channel === channel) {
    return {
      threadTs: replied.threadTs ?? replied.ts,
      ...withoutRanges(message.body, message.mentions, message.reply.fallback),
    };
  }
  const unchanged = { body: message.body, mentions: message.mentions };
  if (!message.thread) {
    return unchanged;
  }
  if (SLACK_TS.test(message.thread)) {
    const known = messageIds.bySlack(channel, message.thread);
    if (known) {
      return { threadTs: known.threadTs ?? message.thread, ...unchanged };
    }
    const threadTs = await rootInSlack(channel, message.thread).catch(() => undefined);
    if (threadTs) {
      return { threadTs, ...unchanged };
    }
  }
  const tagged =
    messageIds.byStanzaId(message.room, message.thread) ?? messageIds.byOriginId(message.room, message.thread);
  return tagged && tagged.channel === channel ? { threadTs: tagged.threadTs ?? tagged.ts, ...unchanged } : unchanged;
};

export class ThreadRoots {
  private readonly known = new Map<string, ThreadRoot>();

  constructor(private readonly limit: number = KNOWN_ROOTS) {}

  remember(channel: string, ts: string, root: ThreadRoot) {
    const key = `${channel} ${ts}`;
    this.known.delete(key);
    this.known.set(key, root);
    for (const oldest of this.known.keys()) {
      if (this.known.size <= this.limit) {
        break;
      }
      this.known.delete(oldest);
    }
  }

  async find(
    channel: string,
    ts: string,
    fetch: () => Promise<ThreadRoot | undefined>,
  ): Promise<ThreadRoot | undefined> {
    const known = this.known.get(`${channel} ${ts}`);
    if (known) {
      return known;
    }
    const fetched = await fetch();
    if (fetched) {
      this.remember(channel, ts, fetched);
    }
    return fetched;
  }
}

export type SlackRepliesClient = {
  conversations: {
    replies: (request: {
      channel: string;
      ts: string;
      limit: number;
      inclusive: boolean;
    }) => Promise<{ messages?: { ts?: string; thread_ts?: string }[] }>;
  };
};

export const rootInSlack =
  (client: SlackRepliesClient) =>
  async (channel: string, ts: string): Promise<string | undefined> => {
    const { messages } = await client.conversations.replies({ channel, ts, limit: 1, inclusive: true });
    const first = messages?.[0];
    return first?.thread_ts ?? first?.ts;
  };
