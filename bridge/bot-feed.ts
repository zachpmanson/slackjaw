import { randomUUID } from 'node:crypto';
import { rename, rm, writeFile } from 'node:fs/promises';
import { localpartOf } from './bot-names.js';
import type { BotState } from './bot-store.js';

export type FeedBot = { name: string; jid: string };

export type BotFeedSnapshot = { version: 1; team?: string; bots: FeedBot[] };

export const botFeedSnapshot = (state: BotState, team?: string): BotFeedSnapshot => ({
  version: 1,
  ...(team ? { team } : {}),
  bots: Object.entries(state.bots)
    .filter(([, entry]) => Object.keys(entry.rooms).length > 0)
    .map(([jid]) => ({ name: localpartOf(jid), jid }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.jid.localeCompare(b.jid)),
});

export const createBotFeed = (path: string, team?: string) => {
  let writes = Promise.resolve();
  return (state: BotState): Promise<void> => {
    const text = `${JSON.stringify(botFeedSnapshot(state, team))}\n`;
    const write = writes.then(async () => {
      const tmp = `${path}.${randomUUID()}`;
      try {
        await writeFile(tmp, text, { flag: 'wx', mode: 0o644 });
        await rename(tmp, path);
      } finally {
        await rm(tmp, { force: true });
      }
    });
    writes = write.catch(() => undefined);
    return write;
  };
};
