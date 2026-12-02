import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createPublicRoomFeed } from '../../bridge/public-room-feed.js';
import type { ChannelInfo } from '../../bridge/reconcile.js';

const channel = (id: string, flags: Partial<ChannelInfo> = {}): ChannelInfo => ({
  id,
  name: 'slack-name',
  isArchived: false,
  isMember: true,
  isPrivate: false,
  ...flags,
});

const fixture = async (t: { after: (fn: () => Promise<void>) => void }) => {
  const dir = await mkdtemp(join(tmpdir(), 'slackjaw-public-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'rooms.json');
  return { path, read: async () => JSON.parse(await readFile(path, 'utf8')) };
};

test('exports only Slack-confirmed active public members with a verified mapped address', async (t) => {
  const { path, read } = await fixture(t);
  let members = [
    channel('C1'),
    channel('C2', { isPrivate: true }),
    channel('C3', { isPrivate: undefined }),
    channel('C4', { isArchived: true }),
    channel('C5', { isArchived: undefined }),
    channel('C6', { isMember: false }),
    channel('C7'),
  ];
  const lookup: string[] = [];
  const feed = createPublicRoomFeed(
    path,
    async () => members,
    async (id) => {
      lookup.push(id);
      return id === 'C7' ? undefined : `stable-${id.toLowerCase()}@muc.example.org`;
    },
    () => 1000,
  );
  await feed.refresh();
  assert.deepEqual(lookup, ['C1', 'C7']);
  assert.deepEqual(await read(), { version: 1, checkedAt: 1000, rooms: ['stable-c1@muc.example.org'] });
  members = [channel('C1', { isPrivate: true }), channel('C8')];
  await feed.refresh();
  assert.deepEqual((await read()).rooms, ['stable-c8@muc.example.org']);
});

test('revocation wins an in-flight refresh and a failed census clears the feed', async (t) => {
  const { path, read } = await fixture(t);
  let failure = false;
  let blocked = false;
  let unblock: () => void = () => {};
  const feed = createPublicRoomFeed(
    path,
    async () => {
      if (failure) throw new Error('directory interrupted');
      return [channel('C1')];
    },
    async () => {
      if (blocked)
        await new Promise<void>((resolve) => {
          unblock = resolve;
        });
      return 'mapped@muc.example.org';
    },
  );
  await feed.refresh();
  assert.deepEqual((await read()).rooms, ['mapped@muc.example.org']);
  blocked = true;
  const old = feed.refresh();
  await Promise.resolve();
  await feed.invalidate();
  unblock();
  await old;
  assert.deepEqual((await read()).rooms, []);
  blocked = false;
  await feed.refresh();
  failure = true;
  await assert.rejects(feed.refresh(), /directory interrupted/);
  assert.deepEqual((await read()).rooms, []);
});
