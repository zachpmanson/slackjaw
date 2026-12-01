import type { AllMiddlewareArgs, SlackEventMiddlewareArgs } from '@slack/bolt';
import type { Bridges } from '../../bridge/bridges.js';
import type { Puppets, SlackSender } from '../../bridge/puppets.js';
import { decodeSlackEntities, type SlackMessage, shouldRelaySlackMessage } from '../../bridge/relay.js';

const senders = new Map<string, SlackSender>();

const findSender = async (client: AllMiddlewareArgs['client'], userId: string): Promise<SlackSender> => {
  const known = senders.get(userId);
  if (known) {
    return known;
  }
  const { user } = await client.users.info({ user: userId });
  const sender = {
    userId,
    username: user?.name,
    displayName: user?.profile?.display_name || user?.real_name,
  };
  senders.set(userId, sender);
  return sender;
};

export const forgetSender = (userId: string) => {
  senders.delete(userId);
};

export const relayToXmpp =
  (bridges: Bridges, puppets: Puppets) =>
  async ({ message, client, logger }: AllMiddlewareArgs & SlackEventMiddlewareArgs<'message'>) => {
    const slackMessage = message as SlackMessage;
    const room = bridges.roomFor(slackMessage.channel);
    if (!room || !shouldRelaySlackMessage(slackMessage)) {
      return;
    }
    try {
      const sender = await findSender(client, slackMessage.user as string);
      await puppets.speak(room, sender, decodeSlackEntities(slackMessage.text as string));
    } catch (error) {
      logger.error(error);
    }
  };
