import type { BridgeLogger, Bridges } from './bridges.js';
import type { ArchiveRequest } from './mam-stanzas.js';
import type { MessageIds, RelayedMessage } from './message-ids.js';
import { isLaterTs, type Positions, type RoomPosition, slackTsAt, timeOfTs } from './positions.js';
import { type OwnSlackIdentity, type RoomMessage, type SlackMessage, shouldRelaySlackMessage } from './relay.js';
import type { ArchivedRoomMessage, ArchivePage } from './xmpp-rooms.js';

export type CatchUpLimits = {
  maxAgeMs: number;
  maxMessages: number;
  threadAgeMs: number;
};

export type HistoryMessage = SlackMessage & {
  ts: string;
  latest_reply?: string;
  edited?: { ts?: string };
};

export type HistoryPage = {
  messages: HistoryMessage[];
  nextCursor?: string;
  gone?: boolean;
};

export type SlackHistory = {
  history: (channel: string, oldest: string, cursor?: string) => Promise<HistoryPage>;
  replies: (channel: string, threadTs: string, oldest: string, cursor?: string) => Promise<HistoryPage>;
};

export type RoomArchive = (room: string, request: ArchiveRequest) => Promise<ArchivePage>;

export type CaughtUpChange =
  | { channel: string; subtype: 'message_changed'; message: HistoryMessage }
  | {
      channel: string;
      subtype: 'message_deleted';
      deleted_ts: string;
      previous_message: Pick<SlackMessage, 'ts' | 'user' | 'bot_id' | 'username'>;
    };

export type Missed<T> = {
  messages: T[];
  dropped: number;
};

export type ThreadRead = {
  root: string;
  messages: HistoryMessage[];
  complete: boolean;
  gone: boolean;
};

export type SlackChanges = {
  edited: HistoryMessage[];
  deleted: RelayedMessage[];
};

export type Side = 'slack' | 'room';

export const PAGE_LIMIT = 20;
export const ARCHIVE_PAGE_SIZE = 100;
export const MAX_ACTIVE_THREADS = 50;
export const THREAD_READS_PER_MINUTE = 50;
const RECENT_KEYS = 5000;
const MINUTE_MS = 60_000;

export const keepNewest = <T>(messages: T[], wanted: (message: T) => boolean, max: number): Missed<T> => {
  let count = 0;
  for (let index = messages.length - 1; index >= 0; index--) {
    if (!wanted(messages[index])) {
      continue;
    }
    count++;
    if (count > max) {
      const dropped = messages.slice(0, index + 1).filter(wanted).length;
      return { messages: messages.slice(index + 1), dropped };
    }
  }
  return { messages, dropped: 0 };
};

const byTs = (a: HistoryMessage, b: HistoryMessage) => (isLaterTs(a.ts, b.ts) ? 1 : isLaterTs(b.ts, a.ts) ? -1 : 0);

const hasNewReplies = (message: HistoryMessage, oldest: string) =>
  message.thread_ts === message.ts && !!message.latest_reply && isLaterTs(message.latest_reply, oldest);

const later = (a: string | undefined, b: string): string => (a && !isLaterTs(b, a) ? a : b);

export class Pacer {
  private readonly recent: number[] = [];

  constructor(
    private readonly perMinute: number,
    private readonly clock: () => number = Date.now,
    private readonly wait: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  ) {}

  async next(): Promise<void> {
    while (this.recent.length >= this.perMinute) {
      const due = this.recent[0] + MINUTE_MS - this.clock();
      if (due <= 0) {
        this.recent.shift();
      } else {
        await this.wait(due);
      }
    }
    this.recent.push(this.clock());
  }
}

export const readSlackThread = async (
  slack: SlackHistory,
  channel: string,
  root: string,
  oldest: string,
  pace: () => Promise<void> = async () => {},
): Promise<ThreadRead> => {
  const messages: HistoryMessage[] = [];
  let gone = false;
  let cursor: string | undefined;
  let pages = 0;
  do {
    await pace();
    const page = await slack.replies(channel, root, oldest, cursor);
    messages.push(...page.messages.map((message) => ({ ...message, channel })));
    gone ||= !!page.gone;
    cursor = page.nextCursor;
    pages++;
  } while (cursor && pages < PAGE_LIMIT);
  return { root, messages, complete: !cursor, gone };
};

const isTombstone = (message: HistoryMessage) => message.subtype === 'tombstone';

export const findSlackChanges = (
  thread: ThreadRead,
  relayed: RelayedMessage[],
  since: string,
  floor: string,
): SlackChanges => {
  const bySlackTs = new Map(relayed.map((message) => [message.ts, message]));
  const current = new Map(thread.messages.map((message) => [message.ts, message]));
  const edited = thread.messages.filter(
    (message) =>
      !isTombstone(message) && bySlackTs.has(message.ts) && !!message.edited?.ts && isLaterTs(message.edited.ts, since),
  );
  const isDeleted = (message: RelayedMessage) => {
    const now = current.get(message.ts);
    if (thread.gone || (now && isTombstone(now))) {
      return true;
    }
    return !now && thread.complete && message.ts !== thread.root && isLaterTs(message.ts, floor);
  };
  const deleted = relayed.filter((message) => !!message.author && isDeleted(message));
  return { edited, deleted };
};

export const collectSlackMissed = async (
  slack: SlackHistory,
  channel: string,
  oldest: string,
  max: number,
  wanted: (message: HistoryMessage) => boolean,
  threads: ThreadRead[] = [],
): Promise<Missed<HistoryMessage>> => {
  const found = new Map<string, HistoryMessage>();
  const add = (message: HistoryMessage) => {
    if (isLaterTs(message.ts, oldest)) {
      found.set(message.ts, { ...message, channel });
    }
  };
  let cursor: string | undefined;
  let pages = 0;
  do {
    const page = await slack.history(channel, oldest, cursor);
    page.messages.forEach(add);
    cursor = page.nextCursor;
    pages++;
  } while (cursor && pages < PAGE_LIMIT && [...found.values()].filter(wanted).length <= max);

  const reads = [...threads];
  const read = new Set(threads.map((thread) => thread.root));
  const newThreads = [...found.values()].filter((message) => hasNewReplies(message, oldest) && !read.has(message.ts));
  for (const root of newThreads) {
    reads.push(await readSlackThread(slack, channel, root.ts, oldest));
  }
  for (const thread of reads) {
    thread.messages.filter((reply) => reply.ts !== thread.root).forEach(add);
  }

  return keepNewest([...found.values()].sort(byTs), wanted, max);
};

export const collectRoomMissed = async (
  archive: RoomArchive,
  room: string,
  after: string | undefined,
  start: Date,
  max: number,
  wanted: (message: ArchivedRoomMessage) => boolean,
): Promise<Missed<ArchivedRoomMessage>> => {
  const pages: ArchivedRoomMessage[][] = [];
  let before = '';
  for (let count = 0; count < PAGE_LIMIT; count++) {
    const page = await archive(room, { start, before, max: ARCHIVE_PAGE_SIZE });
    const seen = after === undefined ? -1 : page.messages.findIndex((message) => message.stanzaId === after);
    pages.unshift(page.messages.slice(seen + 1));
    if (seen !== -1 || page.complete || !page.first || pages.flat().filter(wanted).length > max) {
      break;
    }
    before = page.first;
  }
  return keepNewest(pages.flat(), wanted, max);
};

class RecentKeys {
  private readonly keys = new Set<string>();

  constructor(private readonly limit: number) {}

  add(key: string) {
    this.keys.delete(key);
    this.keys.add(key);
    for (const oldest of this.keys) {
      if (this.keys.size <= this.limit) {
        break;
      }
      this.keys.delete(oldest);
    }
  }

  has(key: string): boolean {
    return this.keys.has(key);
  }
}

export type CatchUpDeps = {
  bridges: Pick<Bridges, 'activeChannels' | 'roomFor' | 'channelFor'>;
  positions: Positions;
  messageIds: Pick<MessageIds, 'bySlack' | 'byStanzaId' | 'activeThreads' | 'inThread'>;
  own: OwnSlackIdentity;
  slack: SlackHistory;
  archive: RoomArchive;
  relaySlack: (message: SlackMessage, sentAt: Date) => Promise<void>;
  relaySlackChange: (change: CaughtUpChange) => Promise<void>;
  relayRoom: (message: RoomMessage, sentAt: Date) => Promise<void>;
  limits: CatchUpLimits;
  logger: BridgeLogger;
  now?: () => Date;
  pacer?: Pacer;
};

type Pending = { sides: Set<Side>; ready: Promise<void>[] };

export class CatchUp {
  private readonly queues = new Map<string, Promise<void>>();
  private readonly pending = new Map<string, Pending>();
  private readonly behind = new Set<string>();
  private readonly relayed = new RecentKeys(RECENT_KEYS);
  private readonly now: () => Date;
  private readonly pacer: Pacer;

  constructor(private readonly deps: CatchUpDeps) {
    this.now = deps.now ?? (() => new Date());
    this.pacer = deps.pacer ?? new Pacer(THREAD_READS_PER_MINUTE);
  }

  slackLive(message: SlackMessage, relay: () => Promise<void>): Promise<void> {
    const room = this.deps.bridges.roomFor(message.channel);
    if (!room) {
      return Promise.resolve();
    }
    const { channel, ts } = message;
    return this.serialize(channel, async () => {
      if (ts && this.knownSlack(channel, ts)) {
        return;
      }
      await this.attempt(channel, 'slack', relay);
      if (ts) {
        this.relayed.add(slackKey(channel, ts));
        if (!this.isBehind(channel, 'slack')) {
          this.save(this.deps.positions.advanceSlack(channel, room, ts));
        }
      }
    });
  }

  roomLive(message: RoomMessage, relay: () => Promise<void>): Promise<void> {
    const channel = this.deps.bridges.channelFor(message.room);
    if (!channel) {
      return Promise.resolve();
    }
    const { room, stanzaId } = message;
    return this.serialize(channel, async () => {
      if (stanzaId && this.knownRoom(room, stanzaId)) {
        return;
      }
      await this.attempt(channel, 'room', relay);
      if (stanzaId) {
        this.relayed.add(roomKey(room, stanzaId));
        this.advanceRoom(channel, room, stanzaId);
      }
    });
  }

  roomUnrelayed(room: string, stanzaId: string): void {
    const channel = this.deps.bridges.channelFor(room);
    if (!channel) {
      return;
    }
    this.serialize(channel, async () => this.advanceRoom(channel, room, stanzaId)).catch(() => undefined);
  }

  reconnected(side: Side, ready: Promise<void> = Promise.resolve()): void {
    if (this.deps.limits.maxMessages <= 0) {
      return;
    }
    for (const channel of this.deps.bridges.activeChannels()) {
      const waiting = this.pending.get(channel);
      if (waiting) {
        waiting.sides.add(side);
        waiting.ready.push(ready);
        continue;
      }
      const pending: Pending = { sides: new Set([side]), ready: [ready] };
      this.pending.set(channel, pending);
      this.serialize(channel, async () => {
        this.pending.delete(channel);
        await Promise.all(pending.ready);
        const room = this.deps.bridges.roomFor(channel);
        if (!room) {
          return;
        }
        if (pending.sides.has('slack') || this.isBehind(channel, 'slack')) {
          await this.run(channel, 'slack', () => this.catchUpSlack(channel, room));
        }
        if (pending.sides.has('room') || this.isBehind(channel, 'room')) {
          await this.run(channel, 'room', () => this.catchUpRoom(channel, room));
        }
      }).catch(() => undefined);
    }
  }

  private async catchUpSlack(channel: string, room: string): Promise<void> {
    const now = this.now();
    const position = this.deps.positions.of(channel, room)?.slackTs;
    if (!position) {
      this.save(this.deps.positions.advanceSlack(channel, room, slackTsAt(now)));
      return;
    }
    const floor = slackTsAt(new Date(now.getTime() - this.deps.limits.maxAgeMs));
    const oldest = isLaterTs(floor, position) ? floor : position;
    const threadFloor = slackTsAt(new Date(now.getTime() - this.deps.limits.threadAgeMs));
    const threads = await this.readActiveThreads(channel, room, threadFloor);
    const lastEdit = await this.catchUpChanges(channel, room, threads, oldest, threadFloor);
    const wanted = (message: HistoryMessage) =>
      shouldRelaySlackMessage(message, this.deps.own) && !this.knownSlack(message.channel, message.ts);
    const { messages, dropped } = await collectSlackMissed(
      this.deps.slack,
      channel,
      oldest,
      this.deps.limits.maxMessages,
      wanted,
      threads,
    );
    if (dropped > 0) {
      this.deps.logger.warn(
        `Skipped at least ${dropped} older Slack messages missed in ${channel}; relaying the newest ${this.deps.limits.maxMessages}`,
      );
    }
    let count = 0;
    for (const message of messages) {
      if (wanted(message)) {
        await this.deps.relaySlack(message, timeOfTs(message.ts));
        this.relayed.add(slackKey(channel, message.ts));
        count++;
      }
      this.save(this.deps.positions.advanceSlack(channel, room, message.ts));
    }
    if (count > 0) {
      this.deps.logger.info(`Caught up ${count} Slack messages from ${channel} to ${room}`);
    }
    if (lastEdit) {
      this.save(this.deps.positions.advanceSlack(channel, room, lastEdit));
    }
  }

  private async readActiveThreads(channel: string, room: string, floor: string): Promise<ThreadRead[]> {
    if (this.deps.limits.threadAgeMs <= 0) {
      return [];
    }
    const active = this.deps.messageIds.activeThreads(room, channel, floor);
    const skipped = active.slice(MAX_ACTIVE_THREADS);
    if (skipped.length > 0) {
      this.deps.logger.warn(
        `Skipped catching up ${skipped.length} less recently active threads in ${channel}: ${skipped.join(', ')}`,
      );
    }
    const reads: ThreadRead[] = [];
    for (const root of active.slice(0, MAX_ACTIVE_THREADS)) {
      reads.push(await readSlackThread(this.deps.slack, channel, root, floor, () => this.pacer.next()));
    }
    return reads;
  }

  private async catchUpChanges(
    channel: string,
    room: string,
    threads: ThreadRead[],
    since: string,
    floor: string,
  ): Promise<string | undefined> {
    let lastEdit: string | undefined;
    let count = 0;
    for (const thread of threads) {
      const relayed = this.deps.messageIds.inThread(room, channel, thread.root).filter((message) => !message.sender);
      const { edited, deleted } = findSlackChanges(thread, relayed, since, floor);
      for (const message of edited) {
        await this.deps.relaySlackChange({ channel, subtype: 'message_changed', message });
        lastEdit = later(lastEdit, message.edited?.ts ?? message.ts);
        count++;
      }
      for (const { ts, author } of deleted) {
        await this.deps.relaySlackChange({
          channel,
          subtype: 'message_deleted',
          deleted_ts: ts,
          previous_message: { ts, user: author?.user, bot_id: author?.botId, username: author?.username },
        });
        count++;
      }
    }
    if (count > 0) {
      this.deps.logger.info(`Caught up ${count} Slack edits and deletes from ${channel} to ${room}`);
    }
    return lastEdit;
  }

  private async catchUpRoom(channel: string, room: string): Promise<void> {
    const now = this.now();
    const position = this.deps.positions.of(channel, room)?.roomPosition;
    if (!position) {
      this.save(this.deps.positions.startRoom(channel, room, now));
      return;
    }
    const { start, after } = archiveRange(position, new Date(now.getTime() - this.deps.limits.maxAgeMs));
    const wanted = (archived: ArchivedRoomMessage) => !!archived.message && !this.knownRoom(room, archived.stanzaId);
    const { messages, dropped } = await collectRoomMissed(
      this.deps.archive,
      room,
      after,
      start,
      this.deps.limits.maxMessages,
      wanted,
    );
    if (dropped > 0) {
      this.deps.logger.warn(
        `Skipped at least ${dropped} older room messages missed in ${room}; relaying the newest ${this.deps.limits.maxMessages}`,
      );
    }
    let count = 0;
    for (const archived of messages) {
      if (archived.message && wanted(archived)) {
        await this.deps.relayRoom(archived.message, archived.sentAt);
        this.relayed.add(roomKey(room, archived.stanzaId));
        count++;
      }
      this.save(this.deps.positions.advanceRoom(channel, room, archived.stanzaId));
    }
    if (count > 0) {
      this.deps.logger.info(`Caught up ${count} room messages from ${room} to ${channel}`);
    }
  }

  private async run(channel: string, side: Side, task: () => Promise<void>): Promise<void> {
    try {
      await task();
      this.behind.delete(`${channel} ${side}`);
    } catch (error) {
      this.behind.add(`${channel} ${side}`);
      this.deps.logger.error(
        `Unable to catch up ${side === 'slack' ? 'Slack' : 'room'} messages for ${channel}`,
        error,
      );
    }
  }

  private async attempt(channel: string, side: Side, relay: () => Promise<void>): Promise<void> {
    try {
      await relay();
    } catch (error) {
      this.behind.add(`${channel} ${side}`);
      throw error;
    }
  }

  private advanceRoom(channel: string, room: string, stanzaId: string) {
    if (!this.isBehind(channel, 'room')) {
      this.save(this.deps.positions.advanceRoom(channel, room, stanzaId));
    }
  }

  private isBehind(channel: string, side: Side): boolean {
    return this.behind.has(`${channel} ${side}`);
  }

  private knownSlack(channel: string, ts: string): boolean {
    return this.relayed.has(slackKey(channel, ts)) || !!this.deps.messageIds.bySlack(channel, ts);
  }

  private knownRoom(room: string, stanzaId: string): boolean {
    return this.relayed.has(roomKey(room, stanzaId)) || !!this.deps.messageIds.byStanzaId(room, stanzaId);
  }

  private save(saving: Promise<void>) {
    saving.catch((error) => this.deps.logger.warn('Unable to save catch-up positions', error));
  }

  private serialize(channel: string, task: () => Promise<void>): Promise<void> {
    const previous = this.queues.get(channel) ?? Promise.resolve();
    const next = previous.then(task, task);
    const settled = next.catch(() => undefined);
    this.queues.set(channel, settled);
    settled.then(() => {
      if (this.queues.get(channel) === settled) {
        this.queues.delete(channel);
      }
    });
    return next;
  }
}

const slackKey = (channel: string, ts: string) => `slack ${channel} ${ts}`;
const roomKey = (room: string, stanzaId: string) => `room ${room} ${stanzaId}`;

export const archiveRange = (position: RoomPosition, floor: Date): { start: Date; after?: string } => {
  if ('stanzaId' in position) {
    return { start: floor, after: position.stanzaId };
  }
  const since = new Date(position.since);
  return { start: since > floor ? since : floor };
};
