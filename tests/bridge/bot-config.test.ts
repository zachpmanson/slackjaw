import assert from 'node:assert';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { readBridgeConfig } from '../../bridge/config.js';

const BASE = {
  XMPP_COMPONENT_DOMAIN: 'user.slack.example.org',
  XMPP_COMPONENT_PASSWORD: 'secret',
  XMPP_MUC_SERVICE: 'muc.slack.example.org',
};

const BOTS = {
  SLACKJAW_BOT_DOMAIN: 'Chat.Example.org',
  SLACKJAW_XMPP_API_URL: 'http://127.0.0.1:5280/api',
  SLACKJAW_XMPP_API_USER: 'slackjaw-api@chat.example.org',
  SLACKJAW_XMPP_API_PASSWORD: 'from-env',
};

describe('bot settings', () => {
  it('turns bots off when SLACKJAW_BOT_DOMAIN is unset, keeping bots.json beside the state file', () => {
    const config = readBridgeConfig({ ...BASE, STATE_DIRECTORY: '/var/lib/slackjaw' });
    assert.equal(config.bots, undefined);
    assert.deepEqual(config.roomMembers, []);
    assert.equal(config.botsFile, '/var/lib/slackjaw/bots.json');
  });

  it('reads the bot domain, extra member domains, admins and API settings', () => {
    const config = readBridgeConfig({
      ...BASE,
      ...BOTS,
      XMPP_ROOM_MEMBER_DOMAINS: 'bots.example.org',
      SLACKJAW_BOT_ADMINS: 'u0zach, U0OPS',
    });
    assert.deepEqual(config.bots, {
      domain: 'chat.example.org',
      allowedDomains: new Set(['chat.example.org', 'bots.example.org']),
      admins: new Set(['U0ZACH', 'U0OPS']),
      api: { url: 'http://127.0.0.1:5280/api', user: 'slackjaw-api@chat.example.org', password: 'from-env' },
    });
  });

  it('prefers the systemd credential xmpp-api-password', async () => {
    const credentials = await mkdtemp(join(tmpdir(), 'slackjaw-credentials-'));
    await writeFile(join(credentials, 'component-password'), 'component\n');
    await writeFile(join(credentials, 'xmpp-api-password'), 'from-credential\n');
    const config = readBridgeConfig({
      XMPP_COMPONENT_DOMAIN: BASE.XMPP_COMPONENT_DOMAIN,
      XMPP_MUC_SERVICE: BASE.XMPP_MUC_SERVICE,
      ...BOTS,
      CREDENTIALS_DIRECTORY: credentials,
    });
    assert.equal(config.bots?.api.password, 'from-credential');
  });

  it('falls back to the environment when the credential is missing', async () => {
    const credentials = await mkdtemp(join(tmpdir(), 'slackjaw-credentials-'));
    await writeFile(join(credentials, 'component-password'), 'component\n');
    const config = readBridgeConfig({
      XMPP_COMPONENT_DOMAIN: BASE.XMPP_COMPONENT_DOMAIN,
      XMPP_MUC_SERVICE: BASE.XMPP_MUC_SERVICE,
      ...BOTS,
      CREDENTIALS_DIRECTORY: credentials,
    });
    assert.equal(config.bots?.api.password, 'from-env');
  });

  it('refuses half-set bot settings', () => {
    assert.throws(
      () => readBridgeConfig({ ...BASE, ...BOTS, SLACKJAW_XMPP_API_PASSWORD: undefined }),
      /xmpp-api-password or SLACKJAW_XMPP_API_PASSWORD/,
    );
    assert.throws(() => readBridgeConfig({ ...BASE, ...BOTS, SLACKJAW_XMPP_API_URL: '' }), /SLACKJAW_XMPP_API_URL/);
    assert.throws(() => readBridgeConfig({ ...BASE, ...BOTS, SLACKJAW_XMPP_API_USER: '' }), /SLACKJAW_XMPP_API_USER/);
    assert.throws(() => readBridgeConfig({ ...BASE, ...BOTS, SLACKJAW_BOT_DOMAIN: '' }), /Set SLACKJAW_BOT_DOMAIN/);
  });

  it('reads XMPP_ROOM_MEMBERS as bare addresses on any domain', () => {
    const config = readBridgeConfig({
      ...BASE,
      XMPP_ROOM_MEMBERS: 'Pingbot@chat.example.org, ,relay@elsewhere.example',
    });
    assert.deepEqual(config.roomMembers, ['pingbot@chat.example.org', 'relay@elsewhere.example']);
    assert.throws(() => readBridgeConfig({ ...BASE, XMPP_ROOM_MEMBERS: 'pingbot' }), /not a bare XMPP address/);
  });

  it('keeps /slackjaw out of SLACKJAW_ADDRESS_COMMANDS', () => {
    assert.throws(
      () =>
        readBridgeConfig({
          ...BASE,
          XMPP_ROOM_OWNERS: 'zach@chat.example.org',
          SLACKJAW_ADDRESS_COMMANDS: '/slackjaw=bot@chat.example.org',
        }),
      /cannot use \/slackjaw/,
    );
  });
});
