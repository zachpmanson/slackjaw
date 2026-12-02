import { readFile } from 'node:fs/promises';

export type BotScope = 'all' | string[];

export type RoomGrant = {
  channel: string;
  granted: boolean;
};

export type BotEntry = {
  scope: BotScope;
  createdBySlackjaw: boolean;
  fromConfig: boolean;
  rooms: Record<string, RoomGrant>;
};

export type BotState = {
  version: 1;
  bots: Record<string, BotEntry>;
};

export const emptyBotState = (): BotState => ({ version: 1, bots: {} });

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

const isScope = (value: unknown): value is BotScope =>
  value === 'all' || (Array.isArray(value) && value.every((channel) => typeof channel === 'string'));

const isRoomGrant = (value: unknown): value is RoomGrant =>
  isRecord(value) && typeof value.channel === 'string' && typeof value.granted === 'boolean';

const isBotEntry = (value: unknown): value is BotEntry =>
  isRecord(value) &&
  isScope(value.scope) &&
  typeof value.createdBySlackjaw === 'boolean' &&
  typeof value.fromConfig === 'boolean' &&
  isRecord(value.rooms) &&
  Object.values(value.rooms).every(isRoomGrant);

export const parseBotState = (text: string): BotState => {
  const parsed = JSON.parse(text) as Partial<BotState>;
  if (parsed.version !== 1 || !isRecord(parsed.bots)) {
    throw new Error('Bot state file has an unknown format');
  }
  for (const [jid, entry] of Object.entries(parsed.bots)) {
    if (!isBotEntry(entry)) {
      throw new Error(`Bot state file has an invalid entry for ${jid}`);
    }
  }
  return parsed as BotState;
};

export const loadBotState = async (path: string): Promise<BotState> => {
  try {
    return parseBotState(await readFile(path, 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return emptyBotState();
    }
    throw error;
  }
};
