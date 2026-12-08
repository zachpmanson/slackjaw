import assert from 'node:assert';
import { describe, it } from 'node:test';
import { type ConversationsClient, slackHistory } from '../../bridge/slack-history.js';

describe('slackHistory', () => {
  it('reads pages of channel history and thread replies', async () => {
    const calls: unknown[] = [];
    const client: ConversationsClient = {
      conversations: {
        history: async (args) => {
          calls.push(['history', args]);
          return {
            messages: [{ ts: '2.000000', user: 'U1', text: 'hi' }, { text: 'no ts' }],
            response_metadata: { next_cursor: 'next' },
          };
        },
        replies: async (args) => {
          calls.push(['replies', args]);
          return { messages: [{ ts: '3.000000', text: 'reply' }], response_metadata: { next_cursor: '' } };
        },
      },
    };
    const history = slackHistory(client);
    assert.deepEqual(await history.history('C1', '1.000000'), {
      messages: [{ ts: '2.000000', user: 'U1', text: 'hi', channel: 'C1' }],
      nextCursor: 'next',
    });
    assert.deepEqual(await history.replies('C1', '2.000000', '1.000000', 'c2'), {
      messages: [{ ts: '3.000000', text: 'reply', channel: 'C1' }],
    });
    assert.deepEqual(calls, [
      ['history', { channel: 'C1', oldest: '1.000000', limit: 200 }],
      ['replies', { channel: 'C1', ts: '2.000000', oldest: '1.000000', limit: 200, cursor: 'c2' }],
    ]);
  });

  it('reads a thread Slack no longer has as gone, and passes on other errors', async () => {
    const failing = (error: string): ConversationsClient => ({
      conversations: {
        history: async () => ({}),
        replies: async () => {
          throw Object.assign(new Error(`An API error occurred: ${error}`), { data: { ok: false, error } });
        },
      },
    });
    assert.deepEqual(await slackHistory(failing('thread_not_found')).replies('C1', '2.000000', '1.000000'), {
      messages: [],
      gone: true,
    });
    await assert.rejects(slackHistory(failing('ratelimited')).replies('C1', '2.000000', '1.000000'), /ratelimited/);
  });
});
