import assert from 'node:assert';
import { describe, it } from 'node:test';
import { mayManageBots, parseBotsCommand } from '../../bridge/bot-commands.js';

describe('parseBotsCommand', () => {
  it('lists bots with no action or with list', () => {
    assert.deepEqual(parseBotsCommand('bots'), { kind: 'list' });
    assert.deepEqual(parseBotsCommand('  Bots   LIST '), { kind: 'list' });
  });

  it('reads create, add, add here and remove', () => {
    assert.deepEqual(parseBotsCommand('bots create'), { kind: 'create' });
    assert.deepEqual(parseBotsCommand('bots add pingbot@chat.example.org'), {
      kind: 'add',
      jid: 'pingbot@chat.example.org',
      here: false,
    });
    assert.deepEqual(parseBotsCommand('bots add pingbot@chat.example.org here'), {
      kind: 'add',
      jid: 'pingbot@chat.example.org',
      here: true,
    });
    assert.deepEqual(parseBotsCommand('bots remove pingbot@chat.example.org'), {
      kind: 'remove',
      jid: 'pingbot@chat.example.org',
    });
  });

  it('answers anything else with help', () => {
    assert.deepEqual(parseBotsCommand(''), { kind: 'help' });
    assert.deepEqual(parseBotsCommand('rooms'), { kind: 'help' });
    assert.equal(parseBotsCommand('bots add').kind, 'help');
    assert.equal(parseBotsCommand('bots add a@b.org there').kind, 'help');
    assert.equal(parseBotsCommand('bots remove').kind, 'help');
    assert.equal(parseBotsCommand('bots create extra').kind, 'help');
    assert.deepEqual(parseBotsCommand('bots launch'), { kind: 'help', problem: "I don't know `bots launch`." });
  });
});

describe('mayManageBots', () => {
  const lookups: string[] = [];
  const lookup = async (userId: string) => {
    lookups.push(userId);
    return { U0ADMIN: { isAdmin: true }, U0OWNER: { isOwner: true }, U0MEMBER: { isAdmin: false, isOwner: false } }[
      userId
    ];
  };

  it('lets the configured users in without asking Slack', async () => {
    lookups.length = 0;
    assert.equal(await mayManageBots('U0LISTED', new Set(['U0LISTED']), lookup), true);
    assert.deepEqual(lookups, []);
  });

  it('lets workspace admins and owners in, and no one else', async () => {
    const admins = new Set<string>();
    assert.equal(await mayManageBots('U0ADMIN', admins, lookup), true);
    assert.equal(await mayManageBots('U0OWNER', admins, lookup), true);
    assert.equal(await mayManageBots('U0MEMBER', admins, lookup), false);
    assert.equal(await mayManageBots('U0UNKNOWN', admins, lookup), false);
  });
});
