import assert from 'node:assert';
import { describe, it } from 'node:test';
import type { DirectMessages } from '../../bridge/direct-messages.js';
import type { SlackSender } from '../../bridge/puppets.js';
import { relayDirectMessage } from '../../listeners/direct-messages/index.js';

const OWN = { userId: 'U0SLACKJAW', botId: 'B0SLACKJAW', appId: 'A0SLACKJAW' };

const relay = async (message: object) => {
  const sent: { userId: string; address?: string; body: string; files?: string[] }[] = [];
  const directMessages = {
    fromSlack: async (
      sender: SlackSender,
      address: string | undefined,
      body: string,
      _mentions: unknown,
      files: { id: string }[],
    ) => {
      sent.push({
        userId: sender.userId,
        address,
        body,
        ...(files.length ? { files: files.map(({ id }) => id) } : {}),
      });
      return { kind: 'sent', to: address ?? 'zach@chat.example.org' };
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
  it('sends a person’s DM to XMPP', async () => {
    assert.deepEqual(await relay({ user: 'U1', text: 'lunch?' }), [
      { userId: 'U1', address: undefined, body: 'lunch?' },
    ]);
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
    assert.deepEqual(
      await relay({ user: 'U1', subtype: 'file_share', text: '', files: [{ id: 'F1', name: 'a.png' }] }),
      [{ userId: 'U1', address: undefined, body: '', files: ['F1'] }],
    );
  });
});
