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
    assert.equal(config.positionsFile, '/var/lib/slackjaw/catch-up.json');
    assert.deepEqual(config.catchUp, { maxAgeMs: 24 * 3_600_000, maxMessages: 100, threadAgeMs: 7 * 86_400_000 });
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

  it('reads XMPP text as XEP-0393 styling unless told it is Markdown', () => {
    assert.equal(readBridgeConfig(BASE).xmppFormat, 'styling');
    assert.equal(readBridgeConfig({ ...BASE, SLACKJAW_XMPP_FORMAT: ' Markdown ' }).xmppFormat, 'markdown');
    assert.equal(readBridgeConfig({ ...BASE, SLACKJAW_XMPP_FORMAT: '' }).xmppFormat, 'styling');
  });

  it('splits Slack posts at 4,000 characters unless told another length', () => {
    assert.equal(readBridgeConfig(BASE).messageLength, 4000);
    assert.equal(readBridgeConfig({ ...BASE, SLACKJAW_MESSAGE_LENGTH: ' 40000 ' }).messageLength, 40000);
  });

  it('refuses a message length Slack would cut short or that leaves no room for text', () => {
    for (const length of ['40001', '99', '0', '-5', '4000.5', 'long']) {
      assert.throws(() => readBridgeConfig({ ...BASE, SLACKJAW_MESSAGE_LENGTH: length }), /SLACKJAW_MESSAGE_LENGTH/);
    }
  });

  it('refuses an unknown XMPP text format', () => {
    assert.throws(() => readBridgeConfig({ ...BASE, SLACKJAW_XMPP_FORMAT: 'html' }), /SLACKJAW_XMPP_FORMAT/);
  });

  it('refuses an unknown time zone', () => {
    assert.throws(() => readBridgeConfig({ ...BASE, SLACKJAW_TIME_ZONE: 'Perth' }), /SLACKJAW_TIME_ZONE/);
  });

  it('caps files at 25 MB and finds the upload service on the parent of the component domain', () => {
    const { files } = readBridgeConfig(BASE);
    assert.equal(files.maxBytes, 25 * 1024 * 1024);
    assert.deepEqual(files.upload, { discoverOn: 'slack.example.org' });
    assert.deepEqual(files.urlHosts, new Set());
  });

  it('reads the file cap, upload service and file hosts', () => {
    const { files } = readBridgeConfig({
      ...BASE,
      SLACKJAW_MAX_FILE_MB: '0.5',
      XMPP_UPLOAD_SERVICE: 'Upload.slack.example.org',
      XMPP_FILE_URL_HOSTS: 'Chat.example.org,slack.example.org',
    });
    assert.equal(files.maxBytes, 512 * 1024);
    assert.deepEqual(files.upload, { service: 'upload.slack.example.org' });
    assert.deepEqual(files.urlHosts, new Set(['chat.example.org', 'slack.example.org']));
  });

  it('refuses a file cap that is not a positive number', () => {
    assert.throws(() => readBridgeConfig({ ...BASE, SLACKJAW_MAX_FILE_MB: 'lots' }), /SLACKJAW_MAX_FILE_MB/);
    assert.throws(() => readBridgeConfig({ ...BASE, SLACKJAW_MAX_FILE_MB: '0' }), /SLACKJAW_MAX_FILE_MB/);
  });

  it('lets the room owners’ domains send direct messages by default', () => {
    const config = readBridgeConfig({
      ...BASE,
      STATE_DIRECTORY: '/var/lib/slackjaw',
      XMPP_ROOM_OWNERS: 'zach@chat.example.org,ops@Example.org',
    });
    assert.deepEqual(config.directMessages, {
      allowedDomains: new Set(['chat.example.org', 'example.org']),
      stateFile: '/var/lib/slackjaw/direct-messages.json',
    });
  });

  it('reads the direct message domains, keeping state beside the state file', () => {
    const config = readBridgeConfig({
      ...BASE,
      SLACKJAW_STATE_FILE: '/srv/state/bridges.json',
      XMPP_ROOM_OWNERS: 'zach@chat.example.org',
      XMPP_DIRECT_MESSAGE_DOMAINS: 'Other.example.org',
    });
    assert.deepEqual(config.directMessages.allowedDomains, new Set(['other.example.org']));
    assert.equal(config.directMessages.stateFile, '/srv/state/direct-messages.json');
    assert.equal(
      readBridgeConfig({ ...BASE, XMPP_ROOM_OWNERS: 'zach@chat.example.org', XMPP_DIRECT_MESSAGE_DOMAINS: '' })
        .directMessages.allowedDomains.size,
      0,
    );
  });

  it('reads the address commands, checked against the direct message domains', () => {
    assert.deepEqual(readBridgeConfig(BASE).addressCommands, []);
    const config = readBridgeConfig({
      ...BASE,
      XMPP_DIRECT_MESSAGE_DOMAINS: 'chat.example.org',
      SLACKJAW_ADDRESS_COMMANDS: '/slippy=slippy@chat.example.org',
    });
    assert.deepEqual(config.addressCommands, [{ command: '/slippy', address: 'slippy@chat.example.org' }]);
    assert.throws(
      () => readBridgeConfig({ ...BASE, SLACKJAW_ADDRESS_COMMANDS: '/slippy=slippy@chat.example.org' }),
      /XMPP_DIRECT_MESSAGE_DOMAINS/,
    );
  });

  it('reads the catch-up limits', () => {
    const config = readBridgeConfig({
      ...BASE,
      SLACKJAW_CATCH_UP_HOURS: '1.5',
      SLACKJAW_CATCH_UP_MESSAGES: '0',
      SLACKJAW_CATCH_UP_THREAD_DAYS: '0.5',
    });
    assert.deepEqual(config.catchUp, { maxAgeMs: 5_400_000, maxMessages: 0, threadAgeMs: 43_200_000 });
  });

  it('refuses a catch-up limit that is not a number', () => {
    assert.throws(
      () => readBridgeConfig({ ...BASE, SLACKJAW_CATCH_UP_MESSAGES: 'lots' }),
      /SLACKJAW_CATCH_UP_MESSAGES/,
    );
    assert.throws(() => readBridgeConfig({ ...BASE, SLACKJAW_CATCH_UP_HOURS: '-1' }), /SLACKJAW_CATCH_UP_HOURS/);
    assert.throws(
      () => readBridgeConfig({ ...BASE, SLACKJAW_CATCH_UP_THREAD_DAYS: 'a week' }),
      /SLACKJAW_CATCH_UP_THREAD_DAYS/,
    );
  });

  it('refuses half of the single-channel variables', () => {
    assert.throws(
      () => readBridgeConfig({ ...BASE, SLACK_BRIDGE_CHANNEL: 'C1' }),
      /SLACK_BRIDGE_CHANNEL and XMPP_ROOM/,
    );
  });
});

describe('readBridgeConfig join and leave notices', () => {
  it('leaves them off by default', () => {
    assert.equal(readBridgeConfig(BASE).joinPart, undefined);
    assert.equal(readBridgeConfig({ ...BASE, SLACKJAW_SHOW_JOIN_PART: 'off' }).joinPart, undefined);
  });

  it('turns them on with a delay of 30 seconds by default', () => {
    assert.deepEqual(readBridgeConfig({ ...BASE, SLACKJAW_SHOW_JOIN_PART: 'true' }).joinPart, { delayMs: 30_000 });
    assert.deepEqual(
      readBridgeConfig({ ...BASE, SLACKJAW_SHOW_JOIN_PART: '1', SLACKJAW_JOIN_PART_DELAY: '5' }).joinPart,
      { delayMs: 5_000 },
    );
  });

  it('refuses a setting that is neither on nor off', () => {
    assert.throws(() => readBridgeConfig({ ...BASE, SLACKJAW_SHOW_JOIN_PART: 'sometimes' }), /SLACKJAW_SHOW_JOIN_PART/);
  });
});
