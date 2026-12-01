import assert from 'node:assert';
import { describe, it } from 'node:test';
import type { ChannelTopic } from '../../bridge/topics.js';
import { relayTopicToXmpp } from '../../listeners/topics/index.js';

const OWN = { userId: 'U0SLACKJAW', botId: 'B0SLACKJAW' };

const setUp = () => {
  const changes: [string, ChannelTopic | undefined][] = [];
  const errors: unknown[] = [];
  const listener = relayTopicToXmpp(
    {
      fromSlack: async (channel, known) => {
        changes.push([channel, known]);
      },
    },
    OWN,
  );
  const send = (event: object) =>
    listener({ event: { channel: 'C1', ...event }, logger: { error: (error) => errors.push(error) } });
  return { changes, errors, send };
};

describe('relayTopicToXmpp', () => {
  it('copies a topic someone set in Slack', async () => {
    const { changes, send } = setUp();
    await send({ subtype: 'channel_topic', user: 'U1', topic: 'Lunch' });
    await send({ subtype: 'group_topic', user: 'U1', topic: 'Secret lunch' });
    assert.deepEqual(changes, [
      ['C1', { topic: 'Lunch' }],
      ['C1', { topic: 'Secret lunch' }],
    ]);
  });

  it('looks the channel up again for a cleared topic or a purpose change', async () => {
    const { changes, send } = setUp();
    await send({ subtype: 'channel_topic', user: 'U1', topic: '' });
    await send({ subtype: 'channel_purpose', user: 'U1', purpose: 'Lunch' });
    assert.deepEqual(changes, [
      ['C1', undefined],
      ['C1', undefined],
    ]);
  });

  it('ignores the topic the bridge set from XMPP, and ordinary messages', async () => {
    const { changes, send } = setUp();
    await send({ subtype: 'channel_topic', user: 'U0SLACKJAW', topic: 'From XMPP' });
    await send({ user: 'U1', text: 'set the topic: x' });
    assert.deepEqual(changes, []);
  });
});
