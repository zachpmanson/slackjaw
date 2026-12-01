import assert from 'node:assert';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { readBridgeConfig } from '../../bridge/config.js';

const BASE = {
  XMPP_COMPONENT_DOMAIN: 'User.Slack.example.org',
  XMPP_COMPONENT_PASSWORD: 'secret',
  XMPP_MUC_SERVICE: 'muc.slack.example.org',
};

describe('readBridgeConfig', () => {
  it('defaults the component service, nick and state file', () => {
    const config = readBridgeConfig({ ...BASE, STATE_DIRECTORY: '/var/lib/slackjaw' });
    assert.equal(config.xmpp.service, 'xmpp://127.0.0.1:5347');
    assert.equal(config.xmpp.domain, 'user.slack.example.org');
    assert.equal(config.xmpp.mucService, 'muc.slack.example.org');
    assert.equal(config.xmpp.nick, 'slack');
    assert.equal(config.stateFile, '/var/lib/slackjaw/bridges.json');
    assert.equal(config.messageIdsFile, '/var/lib/slackjaw/message-ids.json');
    assert.deepEqual(config.xmpp.roomOwners, []);
    assert.equal(config.legacyBridge, undefined);
  });

  it('keeps the message IDs beside a custom state file', () => {
    const config = readBridgeConfig({ ...BASE, SLACKJAW_STATE_FILE: '/srv/slackjaw/state/bridges.json' });
    assert.equal(config.messageIdsFile, '/srv/slackjaw/state/message-ids.json');
  });

  it('reads the room owners as a list of bare JIDs', () => {
    const config = readBridgeConfig({ ...BASE, XMPP_ROOM_OWNERS: ' Zach@chat.example.org, ,ops@example.org' });
    assert.deepEqual(config.xmpp.roomOwners, ['zach@chat.example.org', 'ops@example.org']);
  });

  it('keeps the single-channel variables as one bridge', () => {
    const config = readBridgeConfig({ ...BASE, SLACK_BRIDGE_CHANNEL: 'C1', XMPP_ROOM: 'Locals@muc.chat.example.org' });
    assert.deepEqual(config.legacyBridge, { channel: 'C1', room: 'locals@muc.chat.example.org' });
  });

  it('reads the component password from the systemd credential', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'slackjaw-credentials-'));
    await writeFile(join(directory, 'component-password'), 'from-systemd\n');
    const { XMPP_COMPONENT_PASSWORD: _unused, ...withoutPassword } = BASE;
    const config = readBridgeConfig({ ...withoutPassword, CREDENTIALS_DIRECTORY: directory });
    assert.equal(config.xmpp.password, 'from-systemd');
  });

  it('ignores the old client-login variables', () => {
    const config = readBridgeConfig({ ...BASE, XMPP_SERVICE: 'xmpp://chat.example.org:5222', XMPP_PASSWORD: 'old' });
    assert.equal(config.xmpp.service, 'xmpp://127.0.0.1:5347');
    assert.equal(config.xmpp.password, 'secret');
  });

  it('links XMPP avatars only for the listed domains', () => {
    const config = readBridgeConfig({
      ...BASE,
      XMPP_AVATAR_URL_BASE: 'https://chat.example.org/avatar/',
      XMPP_AVATAR_DOMAINS: 'Chat.example.org, other.example.org',
    });
    assert.deepEqual(config.avatarLinks, {
      urlBase: 'https://chat.example.org/avatar',
      domains: new Set(['chat.example.org', 'other.example.org']),
    });
  });

  it('leaves XMPP avatars off without both avatar variables', () => {
    assert.equal(readBridgeConfig(BASE).avatarLinks, undefined);
    assert.equal(
      readBridgeConfig({ ...BASE, XMPP_AVATAR_URL_BASE: 'https://chat.example.org/avatar' }).avatarLinks,
      undefined,
    );
    assert.equal(readBridgeConfig({ ...BASE, XMPP_AVATAR_DOMAINS: 'chat.example.org' }).avatarLinks, undefined);
  });

  it('reads the time zone for dates and the channels that keep broadcasts as text', () => {
    const defaults = readBridgeConfig(BASE).mentions;
    assert.equal(defaults.timeZone, 'UTC');
    assert.deepEqual([...defaults.plainBroadcastChannels], []);
    const config = readBridgeConfig({
      ...BASE,
      SLACKJAW_TIME_ZONE: 'Australia/Perth',
      SLACK_NO_BROADCAST_CHANNELS: 'c0123, C0456 ,',
    }).mentions;
    assert.equal(config.timeZone, 'Australia/Perth');
    assert.deepEqual([...config.plainBroadcastChannels], ['C0123', 'C0456']);
  });

  it('refuses an unknown time zone', () => {
    assert.throws(() => readBridgeConfig({ ...BASE, SLACKJAW_TIME_ZONE: 'Perth' }), /SLACKJAW_TIME_ZONE/);
  });

  it('refuses half of the single-channel variables', () => {
    assert.throws(
      () => readBridgeConfig({ ...BASE, SLACK_BRIDGE_CHANNEL: 'C1' }),
      /SLACK_BRIDGE_CHANNEL and XMPP_ROOM/,
    );
  });
});
