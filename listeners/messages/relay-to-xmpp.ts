import type { AllMiddlewareArgs, SlackEventMiddlewareArgs } from '@slack/bolt';
import { formatForXmpp, type SlackMessage, shouldRelaySlackMessage } from '../../bridge/relay.js';
import type { XmppRoom } from '../../bridge/xmpp-room.js';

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
  (room: XmppRoom, channel: string) =>
  async ({ message, client, logger }: AllMiddlewareArgs & SlackEventMiddlewareArgs<'message'>) => {
    const slackMessage = message as SlackMessage;
    if (!shouldRelaySlackMessage(slackMessage, channel)) {
      return;
    }
    try {
      const name = await findDisplayName(client, slackMessage.user as string);
      await room.sendGroupchat(formatForXmpp(name, slackMessage.text as string));
    } catch (error) {
      logger.error(error);
    }
  };
