import assert from 'node:assert';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import {
  createPositionWriter,
  emptyPositionState,
  isLaterTs,
  loadPositions,
  Positions,
  slackTsAt,
  timeOfTs,
} from '../../bridge/positions.js';

const ROOM = 'general@muc.example.org';
const tempFile = async () => join(await mkdtemp(join(tmpdir(), 'slackjaw-')), 'catch-up.json');

describe('Slack timestamps', () => {
  it('compares timestamps as times, not text', () => {
    assert.equal(isLaterTs('1700000000.000200', '1700000000.000100'), true);
    assert.equal(isLaterTs('1700000000.000100', '1700000000.000100'), false);
    assert.equal(isLaterTs('999999999.900000', '1700000000.000100'), false);
    assert.equal(isLaterTs('1700000000.000100', undefined), true);
  });

  it('converts between times and timestamps', () => {
    const time = new Date('2026-12-01T12:00:00.250Z');
    assert.equal(slackTsAt(time), '1796126400.250000');
    assert.deepEqual(timeOfTs('1796126400.250999'), time);
  });
});

describe('Positions', () => {
  it('only moves the Slack position forward', async () => {
    const state = emptyPositionState();
    const positions = new Positions(state, async () => {});
    await positions.advanceSlack('C1', ROOM, '1700000000.000200');
    await positions.advanceSlack('C1', ROOM, '1700000000.000100');
    assert.equal(positions.of('C1', ROOM)?.slackTs, '1700000000.000200');
  });

  it('keeps the room position as the last message ID, or when watching started', async () => {
    const positions = new Positions(emptyPositionState(), async () => {});
    const now = new Date('2026-12-01T12:00:00Z');
    await positions.startRoom('C1', ROOM, now);
    assert.deepEqual(positions.of('C1', ROOM)?.roomPosition, { since: now.toISOString() });
    await positions.advanceRoom('C1', ROOM, 's1');
    assert.deepEqual(positions.of('C1', ROOM)?.roomPosition, { stanzaId: 's1' });
  });

  it('forgets the position of a channel that moved to another room', async () => {
    const positions = new Positions(emptyPositionState(), async () => {});
    await positions.advanceSlack('C1', ROOM, '1700000000.000100');
    assert.equal(positions.of('C1', 'other@muc.example.org'), undefined);
    await positions.advanceRoom('C1', 'other@muc.example.org', 's1');
    assert.deepEqual(positions.of('C1', 'other@muc.example.org'), {
      room: 'other@muc.example.org',
      roomPosition: { stanzaId: 's1' },
    });
  });

  it('survives a restart through the file', async () => {
    const path = await tempFile();
    const positions = new Positions(await loadPositions(path), createPositionWriter(path));
    await positions.advanceSlack('C1', ROOM, '1700000000.000100');
    await positions.advanceRoom('C1', ROOM, 's1');
    const reloaded = new Positions(await loadPositions(path), async () => {});
    assert.deepEqual(reloaded.of('C1', ROOM), {
      room: ROOM,
      slackTs: '1700000000.000100',
      roomPosition: { stanzaId: 's1' },
    });
  });

  it('combines writes that overlap', async () => {
    const path = await tempFile();
    const write = createPositionWriter(path);
    const state = emptyPositionState();
    const first = write(state);
    state.bridges.C1 = { room: ROOM, slackTs: '1.000000' };
    const second = write(state);
    const third = write(state);
    assert.equal(second, third);
    await Promise.all([first, second, third]);
    assert.equal(JSON.parse(await readFile(path, 'utf8')).bridges.C1.slackTs, '1.000000');
  });

  it('starts empty without a file', async () => {
    assert.deepEqual(await loadPositions(await tempFile()), emptyPositionState());
  });

  it('refuses a corrupt or invalid file', async () => {
    const path = await tempFile();
    await writeFile(path, '{');
    await assert.rejects(loadPositions(path), /fix or delete it/);
    await writeFile(path, JSON.stringify({ version: 1, bridges: { C1: { room: ROOM, slackTs: 5 } } }));
    await assert.rejects(loadPositions(path), /fix or delete it/);
  });
});
