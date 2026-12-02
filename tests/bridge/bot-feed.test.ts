import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { botFeedSnapshot, createBotFeed } from '../../bridge/bot-feed.js';
import type { BotEntry, BotState } from '../../bridge/bot-store.js';

const entry = (rooms: string[], scope: BotEntry['scope'] = 'all'): BotEntry => ({
  scope,
  createdBySlackjaw: true,
  fromConfig: false,
  rooms: Object.fromEntries(rooms.map((room) => [room, { channel: `C-${room}`, granted: true }])),
});

const state = (bots: Record<string, BotEntry>): BotState => ({ version: 1, bots });

const fixture = async (t: { after: (fn: () => Promise<void>) => void }) => {
  const dir = await mkdtemp(join(tmpdir(), 'slackjaw-bot-feed-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'bots.json');
  return { dir, path, read: async () => JSON.parse(await readFile(path, 'utf8')) };
};

test('lists only bots let into a room, sorted by name, without scopes or rooms', () => {
  const snapshot = botFeedSnapshot(
    state({
      'zeta@slack.example.org': entry(['general@muc.example.org']),
      'pingbot@slack.example.org': entry(['secret-plans@muc.example.org'], ['C0SECRET']),
      'idle@slack.example.org': entry([], []),
      'waiting@slack.example.org': entry([], ['C0NOTBRIDGED']),
      'alpha@bots.example.org': entry(['general@muc.example.org']),
    }),
    'T0TEAM',
  );
  assert.deepEqual(snapshot, {
    version: 1,
    team: 'T0TEAM',
    bots: [
      { name: 'alpha', jid: 'alpha@bots.example.org' },
      { name: 'pingbot', jid: 'pingbot@slack.example.org' },
      { name: 'zeta', jid: 'zeta@slack.example.org' },
    ],
  });
  assert.ok(!JSON.stringify(snapshot).includes('C0SECRET'));
  assert.ok(!JSON.stringify(snapshot).includes('secret-plans'));
});

test('leaves the team out when slackjaw does not know it', () => {
  assert.deepEqual(botFeedSnapshot(state({})), { version: 1, bots: [] });
});

test('writes a world-readable snapshot atomically and follows later changes', async (t) => {
  const { dir, path, read } = await fixture(t);
  const bots = state({ 'pingbot@slack.example.org': entry(['general@muc.example.org']) });
  const publish = createBotFeed(path, 'T0TEAM');
  await publish(bots);
  assert.deepEqual(await read(), {
    version: 1,
    team: 'T0TEAM',
    bots: [{ name: 'pingbot', jid: 'pingbot@slack.example.org' }],
  });
  assert.equal((await stat(path)).mode & 0o777, 0o644 & ~process.umask());
  bots.bots['pingbot@slack.example.org'].rooms = {};
  await publish(bots);
  assert.deepEqual((await read()).bots, []);
  assert.deepEqual(await readdir(dir), ['bots.json']);
});

test('snapshots the state when called, so later changes wait for their own publish', async (t) => {
  const { path, read } = await fixture(t);
  const bots = state({ 'pingbot@slack.example.org': entry(['general@muc.example.org']) });
  const publish = createBotFeed(path);
  const first = publish(bots);
  bots.bots['other@slack.example.org'] = entry(['general@muc.example.org']);
  await first;
  assert.deepEqual(
    (await read()).bots.map((bot: { name: string }) => bot.name),
    ['pingbot'],
  );
  await publish(bots);
  assert.deepEqual(
    (await read()).bots.map((bot: { name: string }) => bot.name),
    ['other', 'pingbot'],
  );
});

test('a failed write does not stop later ones', async (t) => {
  const { dir, path, read } = await fixture(t);
  const bots = state({ 'pingbot@slack.example.org': entry(['general@muc.example.org']) });
  const missing = join(dir, 'missing');
  const publish = createBotFeed(join(missing, 'bots.json'));
  await assert.rejects(publish(bots), { code: 'ENOENT' });
  await mkdir(missing);
  await publish(bots);
  assert.equal(JSON.parse(await readFile(join(missing, 'bots.json'), 'utf8')).bots.length, 1);
  await createBotFeed(path)(bots);
  assert.equal((await read()).bots.length, 1);
});
