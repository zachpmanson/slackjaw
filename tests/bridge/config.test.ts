import assert from 'node:assert';
import { describe, it } from 'node:test';
import { readBridgeConfig } from '../../bridge/config.js';

const BASE = {
  XMPP_SERVICE: 'xmpp://chat.example.org:5222',
  XMPP_DOMAIN: 'chat.example.org',
  XMPP_USERNAME: 'bridge',
  XMPP_PASSWORD: 'secret',
};

describe('readBridgeConfig', () => {
  it('defaults the MUC service, nick and state file', () => {
    const config = readBridgeConfig({ ...BASE, STATE_DIRECTORY: '/var/lib/slackjaw' });
    assert.equal(config.xmpp.mucService, 'muc.chat.example.org');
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

  it('refuses half of the single-channel variables', () => {
    assert.throws(
      () => readBridgeConfig({ ...BASE, SLACK_BRIDGE_CHANNEL: 'C1' }),
      /SLACK_BRIDGE_CHANNEL and XMPP_ROOM/,
    );
  });
});
