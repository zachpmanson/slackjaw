import assert from 'node:assert';
import { describe, it } from 'node:test';
import type { DirectMessages, DirectSlackMessage } from '../../bridge/direct-messages.js';
import type { SlackSender } from '../../bridge/puppets.js';
import { relayDirectMessage } from '../../listeners/direct-messages/index.js';
import { relaySlackReactions } from '../../listeners/reactions/relay-to-xmpp.js';

const OWN = { userId: 'U0SLACKJAW', botId: 'B0SLACKJAW', appId: 'A0SLACKJAW' };

type Relayed = {
  call: string;
  userId: string;
  address?: string;
  body?: string;
  files?: string[];
  slack?: DirectSlackMessage;
  ts?: string;
};

const relay = async (message: object) => {
  const sent: Relayed[] = [];
  const directMessages = {
    fromSlack: async (
      sender: SlackSender,
      address: string | undefined,
      body: string,
      _mentions: unknown,
      files: { id: string }[],
      slack: DirectSlackMessage,
    ) => {
      sent.push({
        call: 'send',
        userId: sender.userId,
        address,
        body,
        ...(files.length ? { files: files.map(({ id }) => id) } : {}),
        slack,
      });
      return { kind: 'sent', to: address ?? 'zach@chat.example.org' };
    },
    correctFromSlack: async (sender: SlackSender, slack: DirectSlackMessage, body: string) => {
      sent.push({ call: 'correct', userId: sender.userId, body, ts: slack.ts });
    },
    retractFromSlack: async (sender: SlackSender, _channel: string, ts: string) => {
      sent.push({ call: 'retract', userId: sender.userId, ts });
    },
  } as unknown as DirectMessages;
  const errors: unknown[] = [];
  const client = {
    users: { info: async ({ user }: { user: string }) => ({ user: { name: user.toLowerCase(), profile: {} } }) },
    chat: { postMessage: async () => assert.fail('replied in Slack') },
  };
  await relayDirectMessage({
    directMessages,
    componentDomain: 'user.example.org',
    allowedDomains: new Set(['chat.example.org']),
    own: OWN,
  })({
    message: { channel: 'D1', channel_type: 'im', ts: '1', ...message },
    client,
    logger: { error: (error: unknown) => errors.push(error) },
  } as never);
  assert.deepEqual(errors, []);
  return sent;
};

describe('relayDirectMessage', () => {
  it('sends a person’s DM to XMPP with where it is in Slack', async () => {
    assert.deepEqual(await relay({ user: 'U1', text: 'lunch?' }), [
      { call: 'send', userId: 'U1', address: undefined, body: 'lunch?', slack: { channel: 'D1', ts: '1' } },
    ]);
  });

  it('passes a thread reply’s thread along', async () => {
    const [sent] = await relay({ user: 'U1', text: 'yes', ts: '2', thread_ts: '1' });
    assert.deepEqual(sent?.slack, { channel: 'D1', ts: '2', thread_ts: '1' });
  });

  it('never sends the bridge’s own DM posts back to XMPP', async () => {
    assert.deepEqual(
      await relay({ subtype: 'bot_message', bot_id: 'B0SLACKJAW', username: 'zach@chat.example.org', text: 'hi' }),
      [],
    );
    assert.deepEqual(await relay({ user: 'U0SLACKJAW', text: 'Start your message with an address' }), []);
  });

  it('skips posts from other bots', async () => {
    assert.deepEqual(await relay({ subtype: 'bot_message', bot_id: 'B0OTHER', text: 'hi' }), []);
  });

  it('sends a person’s files with their DM', async () => {
    const [sent] = await relay({ user: 'U1', subtype: 'file_share', text: '', files: [{ id: 'F1', name: 'a.png' }] });
    assert.deepEqual(sent?.files, ['F1']);
  });

  it('sends a person’s edit as a correction, without the address prefix', async () => {
    assert.deepEqual(
      await relay({
        subtype: 'message_changed',
        message: { user: 'U1', text: 'zach@chat.example.org: lunch?', ts: '1', edited: { ts: '5' } },
        previous_message: { user: 'U1', text: 'zach@chat.example.org: lnuch?', ts: '1' },
      }),
      [{ call: 'correct', userId: 'U1', body: 'lunch?', ts: '1' }],
    );
  });

  it('skips changes that are no edit, and edits by the bridge', async () => {
    assert.deepEqual(
      await relay({
        subtype: 'message_changed',
        message: { user: 'U1', text: 'lunch?', ts: '1' },
        previous_message: { user: 'U1', text: 'lunch?', ts: '1' },
      }),
      [],
    );
    assert.deepEqual(
      await relay({
        subtype: 'message_changed',
        message: { bot_id: 'B0SLACKJAW', username: 'zach@chat.example.org', text: 'b', ts: '1' },
        previous_message: { bot_id: 'B0SLACKJAW', username: 'zach@chat.example.org', text: 'a', ts: '1' },
      }),
      [],
    );
  });

  it('sends a person’s delete as a retraction', async () => {
    assert.deepEqual(
      await relay({
        subtype: 'message_deleted',
        deleted_ts: '1',
        previous_message: { user: 'U1', text: 'oops', ts: '1' },
      }),
      [{ call: 'retract', userId: 'U1', ts: '1' }],
    );
  });

  it('ignores changes outside DMs', async () => {
    assert.deepEqual(
      await relay({
        channel_type: 'channel',
        subtype: 'message_deleted',
        deleted_ts: '1',
        previous_message: { user: 'U1', ts: '1' },
      }),
      [],
    );
  });
});

describe('relaySlackReactions in DMs', () => {
  it('sends the person’s reactions on a relayed DM message to its target', async () => {
    const reacted: string[] = [];
    const listener = relaySlackReactions(
      (channel, ts) =>
        channel === 'D1' && ts === '1'
          ? {
              key: 'D1 zach@chat.example.org m1',
              react: async (sender, reactions) => {
                reacted.push(`${sender.username}: ${reactions.join(' ')}`);
              },
            }
          : undefined,
      OWN.userId,
    );
    const client = {
      users: { info: async ({ user }: { user: string }) => ({ user: { name: user.toLowerCase(), profile: {} } }) },
      reactions: { get: async () => ({ message: { reactions: [{ name: 'tada', users: ['U1'] }] } }) },
    };
    for (const [user, ts] of [
      ['U1', '1'],
      ['U1', '2'],
      [OWN.userId, '1'],
    ]) {
      await listener({
        event: { type: 'reaction_added', user, reaction: 'tada', item: { type: 'message', channel: 'D1', ts } },
        client,
        logger: { error: () => assert.fail('failed') },
      } as unknown as Parameters<typeof listener>[0]);
    }
    assert.deepEqual(reacted, ['u1: 🎉']);
  });
});
