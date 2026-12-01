import assert from 'node:assert';
import { describe, it } from 'node:test';
import type { Bridges } from '../../bridge/bridges.js';
import type { XmppMention } from '../../bridge/mentions.js';
import type { RelayedMessage } from '../../bridge/message-ids.js';
import type { Puppets, SlackSender } from '../../bridge/puppets.js';
import { findOwnIdentity, relayToXmpp } from '../../listeners/messages/relay-to-xmpp.js';

const CHANNEL = 'C0BRIDGE';
const ROOM = 'bridge@muc.example.org';

type Spoken = { sender: SlackSender; body: string; mentions: XmppMention[] };

const fakeClient = (calls: string[] = []) => ({
  auth: {
    test: async () => ({ ok: true, user_id: 'U0SLACKJAW', bot_id: 'B0SLACKJAW' }),
  },
  bots: {
    info: async ({ bot }: { bot: string }) => {
      calls.push(`bots.info ${bot}`);
      const bots: Record<string, object> = {
        B0SLACKJAW: { id: 'B0SLACKJAW', app_id: 'A0SLACKJAW', name: 'slackjaw' },
        B0HOOK: {
          id: 'B0HOOK',
          app_id: 'A0HOOK',
          name: 'incoming-webhook',
          icons: { image_72: 'https://example.org/hook72.png' },
        },
      };
      return { ok: true, bot: bots[bot] };
    },
  },
  users: {
    info: async ({ user }: { user: string }) => {
      calls.push(`users.info ${user}`);
      return { ok: true, user: { id: user, name: user.toLowerCase(), real_name: `Real ${user}` } };
    },
  },
  conversations: {
    info: async ({ channel }: { channel: string }) => ({ ok: true, channel: { id: channel, name: 'ops' } }),
  },
});

const relay = async (message: object, client = fakeClient(), stanzaId?: string, recorded: RelayedMessage[] = []) => {
  const spoken: Spoken[] = [];
  const errors: unknown[] = [];
  const bridges = { roomFor: (channel: string) => (channel === CHANNEL ? ROOM : undefined) } as unknown as Bridges;
  const puppets = {
    speak: async (_room: string, sender: SlackSender, body: string, mentions: XmppMention[] = []) => {
      spoken.push({ sender, body, mentions });
      return stanzaId;
    },
    nickIn: (_room: string, sender: SlackSender) => sender.displayName ?? sender.userId,
    jidFor: (sender: SlackSender) => `${sender.username}@user.example.org/slackjaw`,
  } as unknown as Puppets;
  const own = await findOwnIdentity(client as never);
  const messageIds = {
    record: async (relayed: RelayedMessage) => {
      recorded.push(relayed);
    },
  };
  await relayToXmpp({ bridges, puppets, messageIds, own })({
    message: { channel: CHANNEL, ...message },
    client,
    logger: { error: (error: unknown) => errors.push(error) },
  } as never);
  assert.deepEqual(errors, []);
  return spoken;
};

describe('relayToXmpp', () => {
  it('finds its own user, bot and app at startup', async () => {
    assert.deepEqual(await findOwnIdentity(fakeClient() as never), {
      userId: 'U0SLACKJAW',
      botId: 'B0SLACKJAW',
      appId: 'A0SLACKJAW',
    });
  });

  it('never relays a message it posted from XMPP back to the room', async () => {
    const posted = {
      type: 'message',
      subtype: 'bot_message',
      text: 'hello from XMPP',
      username: 'alice',
      icons: { image_48: 'https://chat.example.org/avatar/alice@chat.example.org' },
      bot_id: 'B0SLACKJAW',
      app_id: 'A0SLACKJAW',
      ts: '1764547200.000100',
    };
    assert.deepEqual(await relay(posted), []);
    assert.deepEqual(await relay({ ...posted, bot_id: 'B0OTHERINSTALL' }), []);
    assert.deepEqual(await relay({ type: 'message', user: 'U0SLACKJAW', text: 'joined', ts: '1' }), []);
  });

  it('relays an app’s Block Kit post as that bot, under its name and icon', async () => {
    const message = {
      type: 'message',
      user: 'U0DEPLOYBOT',
      bot_id: 'B0DEPLOY',
      app_id: 'A0DEPLOY',
      text: 'Deploy finished',
      bot_profile: {
        id: 'B0DEPLOY',
        app_id: 'A0DEPLOY',
        name: 'Deploybot',
        icons: { image_36: 'https://example.org/d36.png', image_72: 'https://example.org/d72.png' },
      },
      blocks: [
        { type: 'header', text: { type: 'plain_text', text: 'Deploy finished' } },
        { type: 'section', text: { type: 'mrkdwn', text: '*api* is live, thanks <@U0ALICE>' } },
      ],
      ts: '1764547200.000200',
    };
    const calls: string[] = [];
    const [spoken] = await relay(message, fakeClient(calls));
    assert.deepEqual(spoken.sender, {
      userId: 'B0DEPLOY',
      botId: 'B0DEPLOY',
      displayName: 'Deploybot',
      avatarUrl: 'https://example.org/d72.png',
    });
    assert.equal(spoken.body, 'Deploy finished\n*api* is live, thanks @Real U0ALICE');
    assert.deepEqual(
      spoken.mentions.map(({ jid }) => jid),
      ['u0alice@user.example.org'],
    );
    assert.ok(!calls.includes('users.info U0DEPLOYBOT'));
  });

  it('relays an incoming webhook’s attachment under the name it posted as', async () => {
    const message = {
      type: 'message',
      subtype: 'bot_message',
      bot_id: 'B0HOOK',
      username: 'Alertmanager',
      text: '',
      attachments: [
        {
          fallback: '[FIRING:1] HighCPU web-1',
          title: '[FIRING:1] HighCPU',
          title_link: 'https://alerts.example.org/#/alerts',
          text: 'CPU above 90% on web-1',
        },
      ],
      ts: '1764547200.000300',
    };
    const [spoken] = await relay(message);
    assert.equal(spoken.sender.displayName, 'Alertmanager');
    assert.equal(spoken.sender.avatarUrl, 'https://example.org/hook72.png');
    assert.equal(spoken.body, '[FIRING:1] HighCPU (https://alerts.example.org/#/alerts)\nCPU above 90% on web-1');
  });

  it('still relays people as themselves', async () => {
    const [spoken] = await relay({ type: 'message', user: 'U0BOB', text: 'hi', ts: '1' });
    assert.equal(spoken.sender.userId, 'U0BOB');
    assert.equal(spoken.sender.botId, undefined);
    assert.equal(spoken.body, 'hi');
  });

  it('skips a bot post with nothing readable', async () => {
    assert.deepEqual(await relay({ type: 'message', bot_id: 'B0HOOK', text: '', blocks: [{ type: 'divider' }] }), []);
  });

  it('records the Slack message with the ID the room gave it', async () => {
    const recorded: RelayedMessage[] = [];
    await relay({ user: 'U1', text: 'hi', ts: '1700000000.000200' }, fakeClient(), 'room-1', recorded);
    assert.deepEqual(recorded, [{ room: ROOM, stanzaId: 'room-1', channel: CHANNEL, ts: '1700000000.000200' }]);
  });

  it('records the thread of a reply also sent to the channel', async () => {
    const recorded: RelayedMessage[] = [];
    await relay(
      {
        user: 'U1',
        text: 'hi',
        subtype: 'thread_broadcast',
        ts: '1700000000.000300',
        thread_ts: '1700000000.000100',
      },
      fakeClient(),
      'room-2',
      recorded,
    );
    assert.equal(recorded[0]?.threadTs, '1700000000.000100');
  });

  it('records nothing when the room gave the message no ID', async () => {
    const recorded: RelayedMessage[] = [];
    await relay({ user: 'U1', text: 'hi', ts: '1700000000.000400' }, fakeClient(), undefined, recorded);
    assert.deepEqual(recorded, []);
  });
});
