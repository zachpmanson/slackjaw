import type { AllMiddlewareArgs, Logger } from '@slack/bolt';
import type { Bridges } from '../../bridge/bridges.js';
import type { MessageIds } from '../../bridge/message-ids.js';
import { emojiToSlackReaction, type ReactionTally, type RoomReactions } from '../../bridge/reactions.js';
import { serialQueues } from './serial.js';

type SlackClient = AllMiddlewareArgs['client'];

export type ReactionsToSlack = {
  client: Pick<SlackClient, 'reactions'>;
  bridges: Pick<Bridges, 'channelFor'>;
  messageIds: Pick<MessageIds, 'byXmppId'>;
  tally: ReactionTally;
  senderOf: (room: string, nick: string) => string;
  logger: Pick<Logger, 'info' | 'warn'>;
};

const slackError = (error: unknown): string | undefined =>
  (error as { data?: { error?: string } } | undefined)?.data?.error;

export const relayReactionsToSlack = ({ client, bridges, messageIds, tally, senderOf, logger }: ReactionsToSlack) => {
  const inOrder = serialQueues();
  return async ({ room, nick, occupantId, messageId, reactions }: RoomReactions) => {
    const channel = bridges.channelFor(room);
    const relayed = channel ? messageIds.byXmppId(room, messageId) : undefined;
    if (!channel || !relayed || relayed.channel !== channel) {
      return;
    }
    const names: string[] = [];
    for (const emoji of reactions) {
      const name = emojiToSlackReaction(emoji);
      if (name) {
        names.push(name);
      } else {
        logger.info(`Skipping the XMPP reaction ${emoji} from ${nick} in ${room}: Slack has no such emoji`);
      }
    }
    const { add, remove } = tally.update(`${channel} ${relayed.ts}`, occupantId ?? senderOf(room, nick), names);
    const target = { channel, timestamp: relayed.ts };
    const attempt = async (call: () => Promise<unknown>, expected: string, action: string) => {
      try {
        await call();
      } catch (error) {
        if (slackError(error) !== expected) {
          logger.warn(`Unable to ${action} on Slack message ${channel} ${relayed.ts}`, error);
        }
      }
    };
    await inOrder(`${channel} ${relayed.ts}`, async () => {
      for (const name of add) {
        await attempt(() => client.reactions.add({ ...target, name }), 'already_reacted', `add :${name}:`);
      }
      for (const name of remove) {
        await attempt(() => client.reactions.remove({ ...target, name }), 'no_reaction', `remove :${name}:`);
      }
    });
  };
};
