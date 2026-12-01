import { readFile, rename, writeFile } from 'node:fs/promises';

export type RelayedMessage = {
  room: string;
  stanzaId: string;
  channel: string;
  ts: string;
  threadTs?: string;
  laterPartsTs?: string[];
};

type StoredMessage = Omit<RelayedMessage, 'room'>;

export type MessageIdState = {
  version: 1;
  rooms: Record<string, StoredMessage[]>;
};

export const MESSAGES_PER_ROOM = 2000;

export const emptyMessageIdState = (): MessageIdState => ({ version: 1, rooms: {} });

const isStoredMessage = (value: unknown): value is StoredMessage => {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const message = value as Record<string, unknown>;
  return (
    typeof message.stanzaId === 'string' &&
    typeof message.channel === 'string' &&
    typeof message.ts === 'string' &&
    (message.threadTs === undefined || typeof message.threadTs === 'string') &&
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
const roomKey = (room: string, stanzaId: string) => `${room} ${stanzaId}`;
const everyTs = (message: RelayedMessage) => [message.ts, ...(message.laterPartsTs ?? [])];

export class MessageIds {
  private readonly bySlackKey = new Map<string, RelayedMessage>();
  private readonly byRoomKey = new Map<string, RelayedMessage>();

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

  latestIn(room: string): RelayedMessage | undefined {
    const latest = this.state.rooms[room]?.at(-1);
    return latest && { room, ...latest };
  }

  private index(message: RelayedMessage) {
    for (const ts of everyTs(message)) {
      this.bySlackKey.set(slackKey(message.channel, ts), message);
    }
    this.byRoomKey.set(roomKey(message.room, message.stanzaId), message);
  }

  private forget(message: RelayedMessage) {
    const messages = this.state.rooms[message.room];
    const position = messages?.findIndex(
      (stored) =>
        stored.stanzaId === message.stanzaId && stored.channel === message.channel && stored.ts === message.ts,
    );
    if (messages && position !== undefined && position !== -1) {
      messages.splice(position, 1);
    }
    this.unindex(message);
  }

  private unindex(message: RelayedMessage) {
    for (const ts of everyTs(message)) {
      const bySlack = slackKey(message.channel, ts);
      const slackEntry = this.bySlackKey.get(bySlack);
      if (slackEntry?.room === message.room && slackEntry.stanzaId === message.stanzaId) {
        this.bySlackKey.delete(bySlack);
      }
    }
    const byRoom = roomKey(message.room, message.stanzaId);
    const roomEntry = this.byRoomKey.get(byRoom);
    if (roomEntry?.channel === message.channel && roomEntry.ts === message.ts) {
      this.byRoomKey.delete(byRoom);
    }
  }
}
