import assert from 'node:assert';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createStateWriter, emptyState, loadState } from '../../bridge/state-store.js';

const tempFile = async () => join(await mkdtemp(join(tmpdir(), 'slackjaw-')), 'bridges.json');

describe('state store', () => {
  it('starts empty when there is no state file', async () => {
    assert.deepEqual(await loadState(await tempFile()), emptyState());
  });

  it('reads back what it saved', async () => {
    const path = await tempFile();
    const state = emptyState();
    state.bridges.C1 = { room: 'general@muc.example.org', channelName: 'general', managed: true, status: 'active' };
    await createStateWriter(path)(state);
    assert.deepEqual(await loadState(path), state);
  });

  it('keeps the last write when saves overlap', async () => {
    const path = await tempFile();
    const save = createStateWriter(path);
    const first = emptyState();
    const second = emptyState();
    second.bridges.C2 = { room: 'two@muc.example.org', channelName: 'two', managed: true, status: 'archived' };
    await Promise.all([save(first), save(second)]);
    assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), second);
  });

  it('refuses a corrupt file instead of starting over', async () => {
    const path = await tempFile();
    await writeFile(path, '{"version":1,"bridges":');
    await assert.rejects(loadState(path));
  });

  it('reads entries saved before channel visibility was recorded', async () => {
    const path = await tempFile();
    const entry = { room: 'r@m', channelName: 'r', managed: true, status: 'active' };
    await writeFile(path, JSON.stringify({ version: 1, bridges: { C1: entry } }));
    assert.deepEqual((await loadState(path)).bridges.C1, entry);
  });

  it('refuses an entry whose visibility is not a boolean', async () => {
    const path = await tempFile();
    await writeFile(
      path,
      JSON.stringify({
        version: 1,
        bridges: { C1: { room: 'r@m', channelName: 'r', managed: true, status: 'active', isPrivate: 'yes' } },
      }),
    );
    await assert.rejects(loadState(path), /invalid entry for C1/);
  });

  it('refuses an entry with an unknown status', async () => {
    const path = await tempFile();
    await writeFile(
      path,
      JSON.stringify({ version: 1, bridges: { C1: { room: 'r@m', channelName: 'r', managed: true, status: 'gone' } } }),
    );
    await assert.rejects(loadState(path), /invalid entry for C1/);
  });
});
