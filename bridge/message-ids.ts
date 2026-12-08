import { readFile, rename, writeFile } from 'node:fs/promises';
import { isLaterTs } from './positions.js';
import type { SlackMessage } from './relay.js';

export type SlackAuthor = {
  user?: string;
  botId?: string;
  username?: string;
};

export type RelayedMessage = {
  room: string;
  stanzaId: string;
  originId?: string;
  messageId?: string;
  sender?: string;
  fileId?: string;
  channel: string;
  ts: string;
  threadTs?: string;
  laterPartsTs?: string[];
  author?: SlackAuthor;
};

type StoredMessage = Omit<RelayedMessage, 'room'>;

export type MessageIdState = {
  version: 1;
  rooms: Record<string, StoredMessage[]>;
};

export const MESSAGES_PER_ROOM = 2000;

export const emptyMessageIdState = (): MessageIdState => ({ version: 1, rooms: {} });

const isOptionalString = (value: unknown): boolean => value === undefined || typeof value === 'string';

const isSlackAuthor = (value: unknown): boolean => {
  if (value === undefined) {
    return true;
  }
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const author = value as Record<string, unknown>;
  return isOptionalString(author.user) && isOptionalString(author.botId) && isOptionalString(author.username);
};

export const slackAuthorOf = ({
  user,
  bot_id: botId,
  username,
}: Pick<SlackMessage, 'user' | 'bot_id' | 'username'>): SlackAuthor =>
  botId ? { botId, ...(username ? { username } : {}) } : { ...(user ? { user } : {}) };

const isStoredMessage = (value: unknown): value is StoredMessage => {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const message = value as Record<string, unknown>;
  return (
    typeof message.stanzaId === 'string' &&
    typeof message.channel === 'string' &&
    typeof message.ts === 'string' &&
    isOptionalString(message.originId) &&
    isOptionalString(message.messageId) &&
    isOptionalString(message.sender) &&
    isOptionalString(message.fileId) &&
    isOptionalString(message.threadTs) &&
    isSlackAuthor(message.author) &&
    (message.laterPartsTs === undefined ||
      (Array.isArray(message.laterPartsTs) && message.laterPartsTs.every((ts) => typeof ts === 'string')))
  );
};

export const parseMessageIdState = (text: string): MessageIdState => {
  const parsed = JSON.parse(text) as Partial<MessageIdState>;
  if (parsed.version !== 1 || typeof parsed.rooms !== 'object' || parsed.rooms === null) {
    throw new Error('Message ID file has an unknown format');
  }
  for (const [room, messages] of Object.entries(parsed.rooms)) {
    if (!Array.isArray(messages) || !messages.every(isStoredMessage)) {
      throw new Error(`Message ID file has an invalid entry for ${room}`);
    }
  }
  return parsed as MessageIdState;
};

export const loadMessageIds = async (path: string): Promise<MessageIdState> => {
  try {
    return parseMessageIdState(await readFile(path, 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return emptyMessageIdState();
    }
    throw new Error(`Unable to read the message ID file ${path}; fix or delete it`, { cause: error });
  }
};

export const createMessageIdWriter = (path: string) => {
  let latest: Promise<void> = Promise.resolve();
  let queued: Promise<void> | undefined;
  return (state: MessageIdState): Promise<void> => {
    if (queued) {
      return queued;
    }
    const write = async () => {
      queued = undefined;
      const temporary = `${path}.tmp`;
      await writeFile(temporary, `${JSON.stringify(state)}\n`, { mode: 0o600, flush: true });
      await rename(temporary, path);
    };
    const next = latest.then(write, write);
    queued = next;
    latest = next;
    return next;
  };
};

const slackKey = (channel: string, ts: string) => `${channel} ${ts}`;
const roomKey = (room: string, id: string) => `${room} ${id}`;
const everyTs = (message: RelayedMessage) => [message.ts, ...(message.laterPartsTs ?? [])];
const senderIds = (message: RelayedMessage) => [message.originId, message.messageId].filter((id): id is string => !!id);

const sameMessage = (a: RelayedMessage, b: RelayedMessage) =>
  a.room === b.room && a.stanzaId === b.stanzaId && a.channel === b.channel && a.ts === b.ts;

export class MessageIds {
  private readonly bySlackKey = new Map<string, RelayedMessage>();
  private readonly byRoomKey = new Map<string, RelayedMessage>();
  private readonly bySenderKey = new Map<string, RelayedMessage>();

  constructor(
    private readonly state: MessageIdState,
    private readonly save: (state: MessageIdState) => Promise<void>,
    private readonly perRoom: number = MESSAGES_PER_ROOM,
  ) {
    for (const [room, messages] of Object.entries(state.rooms)) {
      for (const message of messages) {
        this.index({ room, ...message });
      }
    }
  }

  record(message: RelayedMessage): Promise<void> {
    const { room, ...stored } = message;
    const replaced = [
      ...everyTs(message).map((ts) => this.bySlack(message.channel, ts)),
      this.byStanzaId(room, message.stanzaId),
      ...senderIds(message).map((id) => this.bySenderKey.get(roomKey(room, id))),
    ];
    for (const old of replaced) {
      if (old) {
        this.forget(old);
      }
    }
    const kept = this.state.rooms[room] ?? [];
    kept.push(stored);
    for (const dropped of kept.splice(0, Math.max(0, kept.length - this.perRoom))) {
      this.unindex({ room, ...dropped });
    }
    this.state.rooms[room] = kept;
    this.index(message);
    return this.save(this.state);
  }

  bySlack(channel: string, ts: string): RelayedMessage | undefined {
    return this.bySlackKey.get(slackKey(channel, ts));
  }

  byStanzaId(room: string, stanzaId: string): RelayedMessage | undefined {
    return this.byRoomKey.get(roomKey(room, stanzaId));
  }

  byXmppId(room: string, id: string): RelayedMessage | undefined {
    return this.byStanzaId(room, id) ?? this.bySenderKey.get(roomKey(room, id));
  }

  forgetSlack(channel: string, ts: string): Promise<void> {
    const relayed = this.bySlack(channel, ts);
    if (!relayed) {
      return Promise.resolve();
    }
    this.forget(relayed);
    return this.save(this.state);
  }

  activeThreads(room: string, channel: string, since: string): string[] {
    const latest = new Map<string, string>();
    for (const message of this.state.rooms[room] ?? []) {
      const { threadTs, ts } = message;
      if (message.channel === channel && threadTs && isLaterTs(ts, since) && isLaterTs(ts, latest.get(threadTs))) {
        latest.set(threadTs, ts);
      }
    }
    return [...latest]
      .sort(([, a], [, b]) => (isLaterTs(a, b) ? -1 : isLaterTs(b, a) ? 1 : 0))
      .map(([threadTs]) => threadTs);
  }

  inThread(room: string, channel: string, threadTs: string): RelayedMessage[] {
    return (this.state.rooms[room] ?? [])
      .filter((message) => message.channel === channel && (message.ts === threadTs || message.threadTs === threadTs))
      .map((message) => ({ room, ...message }));
  }

  latestIn(room: string): RelayedMessage | undefined {
    const latest = this.state.rooms[room]?.at(-1);
    return latest && { room, ...latest };
  }

  private index(message: RelayedMessage) {
    for (const [index, key] of this.keysOf(message)) {
      index.set(key, message);
    }
  }

  private forget(message: RelayedMessage) {
    const messages = this.state.rooms[message.room];
    const position = messages?.findIndex((stored) => sameMessage({ room: message.room, ...stored }, message));
    if (messages && position !== undefined && position !== -1) {
      messages.splice(position, 1);
    }
    this.unindex(message);
  }

  private unindex(message: RelayedMessage) {
    for (const [index, key] of this.keysOf(message)) {
      const entry = index.get(key);
      if (entry && sameMessage(entry, message)) {
        index.delete(key);
      }
    }
  }

  private keysOf(message: RelayedMessage): [Map<string, RelayedMessage>, string][] {
    return [
      ...everyTs(message).map((ts): [Map<string, RelayedMessage>, string] => [
        this.bySlackKey,
        slackKey(message.channel, ts),
      ]),
      [this.byRoomKey, roomKey(message.room, message.stanzaId)],
      ...senderIds(message).map((id): [Map<string, RelayedMessage>, string] => [
        this.bySenderKey,
        roomKey(message.room, id),
      ]),
    ];
  }
}
