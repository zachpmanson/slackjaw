import { randomUUID } from 'node:crypto';
import { rename, rm, writeFile } from 'node:fs/promises';
import type { ChannelInfo } from './reconcile.js';

export type PublicRoomFeed = {
  invalidate: () => Promise<void>;
  refresh: () => Promise<void>;
};

export const createPublicRoomFeed = (
  path: string,
  list: () => Promise<ChannelInfo[]>,
  roomFor: (id: string) => Promise<string | undefined>,
  now = Date.now,
): PublicRoomFeed => {
  let generation = 0;
  let writes = Promise.resolve();
  let pending: Promise<void> | undefined;
  const publish = (rooms: string[], checkedAt: number, version: number) => {
    const write = writes.then(async () => {
      if (version !== generation) return;
      const tmp = `${path}.${randomUUID()}`;
      try {
        await writeFile(tmp, JSON.stringify({ version: 1, checkedAt, rooms }), { flag: 'wx', mode: 0o640 });
        if (version === generation) await rename(tmp, path);
      } finally {
        await rm(tmp, { force: true });
      }
    });
    writes = write.catch(() => undefined);
    return write;
  };
  const invalidate = () => publish([], now(), ++generation);
  const refresh = () => {
    if (pending) return pending;
    const version = generation;
    const checkedAt = now();
    pending = (async () => {
      try {
        const members = await list();
        const rooms = new Set<string>();
        for (const channel of members) {
          if (version !== generation) return;
          if (!channel.isMember || channel.isArchived !== false || channel.isPrivate !== false) continue;
          const room = await roomFor(channel.id);
          if (room) rooms.add(room);
        }
        await publish([...rooms].sort(), checkedAt, version);
      } catch (error) {
        await publish([], now(), version);
        throw error;
      }
    })().finally(() => {
      pending = undefined;
    });
    return pending;
  };
  return { invalidate, refresh };
};
