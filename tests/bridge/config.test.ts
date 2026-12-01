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
    assert.deepEqual(config.xmpp.roomOwners, []);
    assert.equal(config.legacyBridge, undefined);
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

  it('refuses half of the single-channel variables', () => {
    assert.throws(
      () => readBridgeConfig({ ...BASE, SLACK_BRIDGE_CHANNEL: 'C1' }),
      /SLACK_BRIDGE_CHANNEL and XMPP_ROOM/,
    );
  });
});
