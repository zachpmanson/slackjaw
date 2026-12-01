import assert from 'node:assert';
import { describe, it } from 'node:test';
import { type UserGroup, UserGroups } from '../../bridge/user-groups.js';

const ENG: UserGroup = { id: 'S1', handle: 'Eng', users: ['U1', 'U2'] };
const OPS: UserGroup = { id: 'S2', handle: 'ops', users: [] };

const logger = () => {
  const warnings: unknown[] = [];
  return { warnings, info: () => {}, warn: (...messages: unknown[]) => warnings.push(messages), error: () => {} };
};

describe('UserGroups', () => {
  it('looks groups up by lower-case handle and by ID', async () => {
    const groups = new UserGroups(async () => [ENG, OPS], logger());
    assert.deepEqual(
      [...(await groups.handles())],
      [
        ['eng', 'S1'],
        ['ops', 'S2'],
      ],
    );
    assert.equal((await groups.byId()).get('S1'), ENG);
  });

  it('lists the groups once, and again when the list is old', async () => {
    let now = 0;
    let calls = 0;
    const groups = new UserGroups(
      async () => {
        calls++;
        return calls === 1 ? [ENG] : [ENG, OPS];
      },
      logger(),
      () => now,
      1000,
    );
    await Promise.all([groups.current(), groups.current()]);
    now = 999;
    assert.deepEqual(await groups.current(), [ENG]);
    assert.equal(calls, 1);
    now = 1000;
    assert.deepEqual(await groups.current(), [ENG, OPS]);
    assert.equal(calls, 2);
  });

  it('keeps the last list when Slack fails, and waits before asking again', async () => {
    let now = 0;
    let fail = false;
    let calls = 0;
    const log = logger();
    const groups = new UserGroups(
      async () => {
        calls++;
        if (fail) {
          throw new Error('missing_scope');
        }
        return [ENG];
      },
      log,
      () => now,
      1000,
    );
    await groups.current();
    fail = true;
    now = 1000;
    assert.deepEqual(await groups.current(), [ENG]);
    assert.deepEqual(await groups.current(), [ENG]);
    assert.equal(calls, 2);
    assert.equal(log.warnings.length, 1);
  });
});
