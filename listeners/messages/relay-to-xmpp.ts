import type { AllMiddlewareArgs, SlackEventMiddlewareArgs } from '@slack/bolt';
import type { Bridges } from '../../bridge/bridges.js';
import { formatForXmpp, type SlackMessage, shouldRelaySlackMessage } from '../../bridge/relay.js';
import type { XmppRooms } from '../../bridge/xmpp-rooms.js';

const displayNames = new Map<string, string>();

const findDisplayName = async (client: AllMiddlewareArgs['client'], userId: string): Promise<string> => {
  const known = displayNames.get(userId);
  if (known) {
    return known;
  }
  const { user } = await client.users.info({ user: userId });
  const name = user?.profile?.display_name || user?.real_name || userId;
  displayNames.set(userId, name);
  return name;
};

export const relayToXmpp =
  (bridges: Bridges, rooms: XmppRooms) =>
  async ({ message, client, logger }: AllMiddlewareArgs & SlackEventMiddlewareArgs<'message'>) => {
    const slackMessage = message as SlackMessage;
    const room = bridges.roomFor(slackMessage.channel);
    if (!room || !shouldRelaySlackMessage(slackMessage)) {
      return;
    }
    try {
      const name = await findDisplayName(client, slackMessage.user as string);
      await rooms.send(room, formatForXmpp(name, slackMessage.text as string));
    } catch (error) {
      logger.error(error);
    }
  };
