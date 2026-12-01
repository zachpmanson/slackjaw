import { readFile, rename, writeFile } from 'node:fs/promises';

export const BRIDGE_STATUSES = ['active', 'archived', 'left', 'deleted'] as const;

export type BridgeStatus = (typeof BRIDGE_STATUSES)[number];

export type BridgeEntry = {
  room: string;
  channelName: string;
  managed: boolean;
  status: BridgeStatus;
  isPrivate?: boolean;
};

export type BridgeState = {
  version: 1;
  bridges: Record<string, BridgeEntry>;
};

export const emptyState = (): BridgeState => ({ version: 1, bridges: {} });

const isBridgeEntry = (value: unknown): value is BridgeEntry => {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const entry = value as Record<string, unknown>;
  return (
    typeof entry.room === 'string' &&
    typeof entry.channelName === 'string' &&
    typeof entry.managed === 'boolean' &&
    (entry.isPrivate === undefined || typeof entry.isPrivate === 'boolean') &&
    BRIDGE_STATUSES.includes(entry.status as BridgeStatus)
  );
};

export const parseState = (text: string): BridgeState => {
  const parsed = JSON.parse(text) as Partial<BridgeState>;
  if (parsed.version !== 1 || typeof parsed.bridges !== 'object' || parsed.bridges === null) {
    throw new Error('Bridge state file has an unknown format');
  }
  for (const [channel, entry] of Object.entries(parsed.bridges)) {
    if (!isBridgeEntry(entry)) {
      throw new Error(`Bridge state file has an invalid entry for ${channel}`);
    }
  }
  return parsed as BridgeState;
};

export const loadState = async (path: string): Promise<BridgeState> => {
  try {
    return parseState(await readFile(path, 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return emptyState();
    }
    throw error;
  }
};

export const createStateWriter = <State = BridgeState>(path: string) => {
  let queue: Promise<void> = Promise.resolve();
  return (state: State): Promise<void> => {
    const text = `${JSON.stringify(state, null, 2)}\n`;
    const write = async () => {
      const temporary = `${path}.tmp`;
      await writeFile(temporary, text, { mode: 0o600, flush: true });
      await rename(temporary, path);
    };
    queue = queue.then(write, write);
    return queue;
  };
};
