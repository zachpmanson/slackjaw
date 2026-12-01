import assert from 'node:assert';
import { describe, it } from 'node:test';
import type { BotSummary } from '../../bridge/bot-access.js';
import { BotAccountError, BotAccounts, type NewBot } from '../../bridge/bot-accounts.js';
import type { BotScope } from '../../bridge/bot-store.js';
import type { Download } from '../../bridge/downloads.js';
import { type XmppAdminApi, XmppApiError } from '../../bridge/xmpp-admin-api.js';

const DOMAIN = 'chat.example.org';
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);

class FakeApi implements XmppAdminApi {
  readonly calls: string[] = [];
  failWith?: XmppApiError;

  private async call(text: string) {
    this.calls.push(text);
    if (this.failWith) throw this.failWith;
  }

  register(user: string, host: string, password: string) {
    return this.call(`register ${user}@${host} ${password}`);
  }

  unregister(user: string, host: string) {
    return this.call(`unregister ${user}@${host}`);
  }

  changePassword(user: string, host: string, password: string) {
    return this.call(`change_password ${user}@${host} ${password}`);
  }

  setPhoto(user: string, host: string, type: string, data: Buffer) {
    return this.call(`photo ${user}@${host} ${type} ${data.length}`);
  }
}

class FakeAccess {
  readonly bots = new Map<string, BotSummary>();
  readonly calls: string[] = [];

  get(jid: string) {
    return this.bots.get(jid);
  }

  async setScope(jid: string, scope: BotScope, createdBySlackjaw = false) {
    this.calls.push(`scope ${jid} ${JSON.stringify(scope)} ${createdBySlackjaw}`);
    this.bots.set(jid, { jid, scope, createdBySlackjaw, fromConfig: false, rooms: [] });
  }

  async forget(jid: string) {
    this.calls.push(`forget ${jid}`);
    this.bots.delete(jid);
  }
}

const logged: unknown[][] = [];
const logger = {
  info: (...messages: unknown[]) => logged.push(messages),
  warn: (...messages: unknown[]) => logged.push(messages),
  error: (...messages: unknown[]) => logged.push(messages),
};

const setUp = (download: Download = { kind: 'file', data: PNG }) => {
  const api = new FakeApi();
  const access = new FakeAccess();
  const accounts = new BotAccounts({
    api,
    access,
    domain: DOMAIN,
    downloadAvatar: async () => download,
    logger,
    generate: () => 'generated-password-0123456789',
  });
  return { api, access, accounts };
};

const NEW_BOT: NewBot = { username: 'pingbot', scope: 'all' };

describe('BotAccounts', () => {
  it('registers the bot with a generated password, never logging it', async () => {
    const { api, accounts } = setUp();
    logged.length = 0;
    assert.deepEqual(await accounts.create(NEW_BOT), {
      kind: 'created',
      jid: 'pingbot@chat.example.org',
      password: 'generated-password-0123456789',
    });
    assert.deepEqual(api.calls, ['register pingbot@chat.example.org generated-password-0123456789']);
    assert.doesNotMatch(JSON.stringify(logged.flat().map(String)), /generated-password/);
  });

  it('uses the password the admin chose', async () => {
    const { api, accounts } = setUp();
    await accounts.create({ ...NEW_BOT, password: 'my own password' });
    assert.deepEqual(api.calls, ['register pingbot@chat.example.org my own password']);
  });

  it('turns an existing account into a clear refusal', async () => {
    const { api, accounts } = setUp();
    api.failWith = new XmppApiError('register', 'exists', 409, 'User pingbot@chat.example.org already registered');
    assert.deepEqual(await accounts.create(NEW_BOT), {
      kind: 'refused',
      problem:
        'pingbot@chat.example.org already exists. Pick another username, or add it with `/slackjaw bots add pingbot@chat.example.org`.',
    });
  });

  it('points at api_permissions when the API user may not register', async () => {
    const { api, accounts } = setUp();
    api.failWith = new XmppApiError('register', 'unknown-command', 400, 'unknown_command');
    const creation = await accounts.create(NEW_BOT);
    assert.equal(creation.kind, 'refused');
    assert.match(creation.kind === 'refused' ? creation.problem : '', /api_permissions/);
  });

  it('refuses a bot already on the list without calling the API', async () => {
    const { api, access, accounts } = setUp();
    await access.setScope('pingbot@chat.example.org', 'all');
    assert.equal((await accounts.create(NEW_BOT)).kind, 'refused');
    assert.deepEqual(api.calls, []);
  });

  it('records the new bot as created by slackjaw and sets its avatar from the checked bytes', async () => {
    const { api, access, accounts } = setUp();
    const told: string[] = [];
    await accounts.finishCreating('pingbot@chat.example.org', { ...NEW_BOT, avatar: { id: 'F1' } }, async (text) => {
      told.push(text);
    });
    assert.deepEqual(access.calls, ['scope pingbot@chat.example.org "all" true']);
    assert.deepEqual(api.calls, ['photo pingbot@chat.example.org image/png 9']);
    assert.deepEqual(told, []);
  });

  it('tells the admin when the avatar is not an image', async () => {
    const { api, accounts } = setUp({ kind: 'file', data: Buffer.from('<html>') });
    const told: string[] = [];
    await accounts.finishCreating('pingbot@chat.example.org', { ...NEW_BOT, avatar: { id: 'F1' } }, async (text) => {
      told.push(text);
    });
    assert.deepEqual(api.calls, []);
    assert.deepEqual(told, [
      "I couldn't set the avatar of pingbot@chat.example.org. The avatar is not a PNG, JPEG, GIF or WebP image.",
    ]);
  });

  it('resets and deletes only accounts slackjaw created', async () => {
    const { api, access, accounts } = setUp();
    await access.setScope('added@chat.example.org', 'all');
    await assert.rejects(accounts.resetPassword('added@chat.example.org'), BotAccountError);
    await assert.rejects(accounts.delete('added@chat.example.org'), BotAccountError);
    assert.deepEqual(api.calls, []);

    await access.setScope('pingbot@chat.example.org', 'all', true);
    assert.equal(await accounts.resetPassword('pingbot@chat.example.org'), 'generated-password-0123456789');
    await accounts.delete('pingbot@chat.example.org');
    assert.deepEqual(api.calls, [
      'change_password pingbot@chat.example.org generated-password-0123456789',
      'unregister pingbot@chat.example.org',
    ]);
    assert.equal(access.get('pingbot@chat.example.org'), undefined);
  });

  it('keeps the bot on the list when the server refuses to delete it', async () => {
    const { api, access, accounts } = setUp();
    await access.setScope('pingbot@chat.example.org', 'all', true);
    api.failWith = new XmppApiError('unregister', 'refused', 403, 'AccessRules');
    await assert.rejects(accounts.delete('pingbot@chat.example.org'), /api_permissions/);
    assert.ok(access.get('pingbot@chat.example.org'));
  });
});
