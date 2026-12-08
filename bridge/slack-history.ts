import type { HistoryMessage, HistoryPage, SlackHistory } from './catch-up.js';

type ListedMessage = { ts?: string };

type ListResponse = {
  messages?: ListedMessage[];
  response_metadata?: { next_cursor?: string };
};

export type ConversationsClient = {
  conversations: {
    history: (args: { channel: string; oldest: string; limit: number; cursor?: string }) => Promise<ListResponse>;
    replies: (args: {
      channel: string;
      ts: string;
      oldest: string;
      limit: number;
      cursor?: string;
    }) => Promise<ListResponse>;
  };
};

const PAGE_SIZE = 200;

const toPage = (channel: string, response: ListResponse): HistoryPage => {
  const messages = (response.messages ?? [])
    .filter((message): message is ListedMessage & { ts: string } => typeof message.ts === 'string')
    .map((message) => ({ ...message, channel }) as HistoryMessage);
  const nextCursor = response.response_metadata?.next_cursor;
  return { messages, ...(nextCursor ? { nextCursor } : {}) };
};

const isThreadNotFound = (error: unknown): boolean =>
  (error as { data?: { error?: string } } | undefined)?.data?.error === 'thread_not_found';

export const slackHistory = (client: ConversationsClient): SlackHistory => ({
  history: async (channel, oldest, cursor) =>
    toPage(
      channel,
      await client.conversations.history({ channel, oldest, limit: PAGE_SIZE, ...(cursor ? { cursor } : {}) }),
    ),
  replies: async (channel, threadTs, oldest, cursor) => {
    try {
      return toPage(
        channel,
        await client.conversations.replies({
          channel,
          ts: threadTs,
          oldest,
          limit: PAGE_SIZE,
          ...(cursor ? { cursor } : {}),
        }),
      );
    } catch (error) {
      if (isThreadNotFound(error)) {
        return { messages: [], gone: true };
      }
      throw error;
    }
  },
});
