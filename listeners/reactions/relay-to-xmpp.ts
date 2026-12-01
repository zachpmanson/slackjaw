import type { AllMiddlewareArgs, SlackEventMiddlewareArgs } from '@slack/bolt';
import type { Bridges } from '../../bridge/bridges.js';
import type { MessageIds } from '../../bridge/message-ids.js';
import type { Puppets } from '../../bridge/puppets.js';
import { slackReactionToEmoji } from '../../bridge/reactions.js';
import { findSender } from '../messages/relay-to-xmpp.js';
import { serialQueues } from './serial.js';

type SlackClient = AllMiddlewareArgs['client'];
type ReactionArgs = AllMiddlewareArgs & SlackEventMiddlewareArgs<'reaction_added' | 'reaction_removed'>;
type ReactionItem = { type?: string; channel?: string; ts?: string };

const SENT_SETS_KEPT = 5000;

export const slackReactionsBy = async (
  client: SlackClient,
  channel: string,
  ts: string,
  userId: string,
): Promise<string[]> => {
  const { message } = await client.reactions.get({ channel, timestamp: ts, full: true });
  return (message?.reactions ?? [])
    .filter((reaction) => reaction.name && reaction.users?.includes(userId))
    .map((reaction) => reaction.name as string);
};

export const xmppReactionsFor = (names: string[]): string[] => [
  ...new Set(names.map(slackReactionToEmoji).filter((emoji): emoji is string => !!emoji)),
];

export const relayReactionToXmpp = (
  bridges: Pick<Bridges, 'roomFor'>,
  puppets: Pick<Puppets, 'react'>,
  messageIds: Pick<MessageIds, 'bySlack'>,
  botUserId: string,
) => {
  const inOrder = serialQueues();
  const sent = new Map<string, string>();
  return async ({ event, client, logger }: ReactionArgs) => {
    const userId = event.user;
    const { type, channel, ts } = event.item as ReactionItem;
    if (userId === botUserId || type !== 'message' || !channel || !ts) {
      return;
    }
    const room = bridges.roomFor(channel);
    const relayed = room ? messageIds.bySlack(channel, ts) : undefined;
    if (!room || !relayed || relayed.room !== room) {
      return;
    }
    const key = `${room} ${relayed.stanzaId} ${userId}`;
    try {
      await inOrder(key, async () => {
        const reactions = xmppReactionsFor(await slackReactionsBy(client, channel, ts, userId));
        const summary = reactions.join(' ');
        if (sent.get(key) === summary) {
          return;
        }
        await puppets.react(room, await findSender(client, userId), relayed.stanzaId, reactions);
        sent.delete(key);
        sent.set(key, summary);
        const oldest = sent.keys().next().value;
        if (sent.size > SENT_SETS_KEPT && oldest !== undefined) {
          sent.delete(oldest);
        }
      });
    } catch (error) {
      logger.error('Unable to relay a Slack reaction to XMPP', error);
    }
  };
};
