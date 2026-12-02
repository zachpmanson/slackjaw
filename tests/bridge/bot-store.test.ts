import assert from 'node:assert';
import { mkdtemp, readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { type BotState, loadBotState, parseBotState } from '../../bridge/bot-store.js';
import { createStateWriter } from '../../bridge/state-store.js';

const STATE: BotState = {
  version: 1,
  bots: {
    'pingbot@chat.example.org': {
      scope: ['C0GENERAL'],
      createdBySlackjaw: true,
      fromConfig: false,
      rooms: { 'general@muc.example.org': { channel: 'C0GENERAL', granted: true } },
    },
  },
};

describe('bot state', () => {
  it('starts empty when there is no file', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'slackjaw-bots-'));
    assert.deepEqual(await loadBotState(join(directory, 'bots.json')), { version: 1, bots: {} });
  });

  it('writes atomically, readable only by slackjaw, and reads back the same', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'slackjaw-bots-'));
    const path = join(directory, 'bots.json');
    await createStateWriter<BotState>(path)(STATE);
    assert.deepEqual(await loadBotState(path), STATE);
    assert.equal((await stat(path)).mode & 0o777, 0o600);
    assert.doesNotMatch(await readFile(path, 'utf8'), /password/i);
  });

  it('refuses a file it does not understand instead of starting over', () => {
    assert.throws(() => parseBotState('{"version":2,"bots":{}}'), /unknown format/);
    assert.throws(
      () =>
        parseBotState(
          '{"version":1,"bots":{"a@b.org":{"scope":"some","createdBySlackjaw":false,"fromConfig":false,"rooms":{}}}}',
        ),
      /invalid entry for a@b.org/,
    );
    assert.throws(
      () =>
        parseBotState(
          '{"version":1,"bots":{"a@b.org":{"scope":"all","createdBySlackjaw":false,"fromConfig":false,"rooms":{"r@m.org":{"granted":true}}}}}',
        ),
      /invalid entry/,
    );
  });
});
