import type { AllMiddlewareArgs, SlackEventMiddlewareArgs } from '@slack/bolt';
import type { Bridges } from '../../bridge/bridges.js';
import type { MessageIds } from '../../bridge/message-ids.js';
import type { Puppets, SlackSender } from '../../bridge/puppets.js';
import { slackReactionToEmoji } from '../../bridge/reactions.js';
import { slackMetadataElement } from '../../bridge/slack-metadata.js';
import { findSender } from '../messages/relay-to-xmpp.js';
import { serialQueues } from './serial.js';

type SlackClient = AllMiddlewareArgs['client'];
type ReactionArgs = AllMiddlewareArgs & SlackEventMiddlewareArgs<'reaction_added' | 'reaction_removed'>;
type ReactionItem = { type?: string; channel?: string; ts?: string };

export type XmppReactionTarget = {
  key: string;
  react: (sender: SlackSender, reactions: string[]) => Promise<void>;
};

export type XmppReactionTargets = (channel: string, ts: string) => XmppReactionTarget | undefined;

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

export const xmppReactionsFor = (names: string[]): { reactions: string[]; skipped: string[] } => {
  const reactions = new Set<string>();
  const skipped: string[] = [];
  for (const name of names) {
    const emoji = slackReactionToEmoji(name);
    if (emoji) {
      reactions.add(emoji);
    } else {
      skipped.push(name);
    }
  }
  return { reactions: [...reactions], skipped };
};

export const relaySlackReactions = (targetOf: XmppReactionTargets, botUserId: string) => {
  const inOrder = serialQueues();
  const sent = new Map<string, string>();
  return async ({ event, client, logger }: ReactionArgs) => {
    const userId = event.user;
    const { type, channel, ts } = event.item as ReactionItem;
    if (userId === botUserId || type !== 'message' || !channel || !ts) {
      return;
    }
    const target = targetOf(channel, ts);
    if (!target) {
      return;
    }
    const key = `${target.key} ${userId}`;
    try {
      await inOrder(key, async () => {
        const { reactions, skipped } = xmppReactionsFor(await slackReactionsBy(client, channel, ts, userId));
        for (const name of skipped) {
          logger.info(
            `Skipping the Slack reaction :${name}: from ${userId} on ${channel} ${ts}: it has no Unicode emoji`,
          );
        }
        const summary = reactions.join(' ');
        if (sent.get(key) === summary) {
          return;
        }
        await target.react(await findSender(client, userId), reactions);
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

export const relayReactionToXmpp = (
  bridges: Pick<Bridges, 'roomFor'>,
  puppets: Pick<Puppets, 'react'>,
  messageIds: Pick<MessageIds, 'bySlack'>,
  botUserId: string,
) =>
  relaySlackReactions((channel, ts) => {
    const room = bridges.roomFor(channel);
    const relayed = room ? messageIds.bySlack(channel, ts) : undefined;
    if (!room || !relayed || relayed.room !== room) {
      return undefined;
    }
    return {
      key: `${room} ${relayed.stanzaId}`,
      react: (sender, reactions) =>
        puppets.react(room, sender, relayed.stanzaId, reactions, [
          slackMetadataElement({ channel, ts, thread: relayed.threadTs ?? ts, user: sender.userId }),
        ]),
    };
  }, botUserId);
