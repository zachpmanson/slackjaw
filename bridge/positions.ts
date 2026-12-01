import { readFile, rename, writeFile } from 'node:fs/promises';

export type RoomPosition = { stanzaId: string } | { since: string };

export type BridgePosition = {
  room: string;
  slackTs?: string;
  roomPosition?: RoomPosition;
};

export type PositionState = {
  version: 1;
  bridges: Record<string, BridgePosition>;
};

export const emptyPositionState = (): PositionState => ({ version: 1, bridges: {} });

const isRoomPosition = (value: unknown): value is RoomPosition => {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const position = value as Record<string, unknown>;
  return typeof position.stanzaId === 'string' || typeof position.since === 'string';
};

const isBridgePosition = (value: unknown): value is BridgePosition => {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const position = value as Record<string, unknown>;
  return (
    typeof position.room === 'string' &&
    (position.slackTs === undefined || typeof position.slackTs === 'string') &&
    (position.roomPosition === undefined || isRoomPosition(position.roomPosition))
  );
};

export const parsePositionState = (text: string): PositionState => {
  const parsed = JSON.parse(text) as Partial<PositionState>;
  if (parsed.version !== 1 || typeof parsed.bridges !== 'object' || parsed.bridges === null) {
    throw new Error('Catch-up position file has an unknown format');
  }
  for (const [channel, position] of Object.entries(parsed.bridges)) {
    if (!isBridgePosition(position)) {
      throw new Error(`Catch-up position file has an invalid entry for ${channel}`);
    }
  }
  return parsed as PositionState;
};

export const loadPositions = async (path: string): Promise<PositionState> => {
  try {
    return parsePositionState(await readFile(path, 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return emptyPositionState();
    }
    throw new Error(`Unable to read the catch-up position file ${path}; fix or delete it`, { cause: error });
  }
};

export const createPositionWriter = (path: string) => {
  let latest: Promise<void> = Promise.resolve();
  let queued: Promise<void> | undefined;
  return (state: PositionState): Promise<void> => {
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

const slackMicros = (ts: string): bigint => {
  const [seconds, fraction = ''] = ts.split('.');
  return BigInt(seconds) * 1_000_000n + BigInt(fraction.padEnd(6, '0').slice(0, 6));
};

export const isLaterTs = (ts: string, than: string | undefined): boolean =>
  than === undefined || slackMicros(ts) > slackMicros(than);

export const slackTsAt = (time: Date): string => (time.getTime() / 1000).toFixed(6);

export const timeOfTs = (ts: string): Date => new Date(Number(slackMicros(ts) / 1000n));

export class Positions {
  constructor(
    private readonly state: PositionState,
    private readonly save: (state: PositionState) => Promise<void>,
  ) {}

  of(channel: string, room: string): BridgePosition | undefined {
    const position = this.state.bridges[channel];
    return position?.room === room ? position : undefined;
  }

  startRoom(channel: string, room: string, now: Date): Promise<void> {
    this.entry(channel, room).roomPosition = { since: now.toISOString() };
    return this.save(this.state);
  }

  advanceSlack(channel: string, room: string, ts: string): Promise<void> {
    const position = this.entry(channel, room);
    if (!isLaterTs(ts, position.slackTs)) {
      return Promise.resolve();
    }
    position.slackTs = ts;
    return this.save(this.state);
  }

  advanceRoom(channel: string, room: string, stanzaId: string): Promise<void> {
    const position = this.entry(channel, room);
    position.roomPosition = { stanzaId };
    return this.save(this.state);
  }

  private entry(channel: string, room: string): BridgePosition {
    const existing = this.state.bridges[channel];
    if (existing?.room === room) {
      return existing;
    }
    const fresh: BridgePosition = { room };
    this.state.bridges[channel] = fresh;
    return fresh;
  }
}
