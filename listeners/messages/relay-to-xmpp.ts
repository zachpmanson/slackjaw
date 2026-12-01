import type { AllMiddlewareArgs, SlackEventMiddlewareArgs } from '@slack/bolt';
import { slackAvatarUrl } from '../../bridge/avatars.js';
import type { Bridges } from '../../bridge/bridges.js';
import { type MentionedUser, slackMentionIds, slackToXmpp } from '../../bridge/mentions.js';
import type { Puppets, SlackSender } from '../../bridge/puppets.js';
import { type SlackMessage, shouldRelaySlackMessage } from '../../bridge/relay.js';

type SlackClient = AllMiddlewareArgs['client'];

const senders = new Map<string, SlackSender>();
const channelNames = new Map<string, string>();

export const findSender = async (client: SlackClient, userId: string): Promise<SlackSender> => {
  const known = senders.get(userId);
  if (known) {
    return known;
  }
  const { user } = await client.users.info({ user: userId });
  const sender = {
    userId,
    username: user?.name,
    displayName: user?.profile?.display_name || user?.real_name,
    avatarUrl: slackAvatarUrl(user?.profile),
  };
  senders.set(userId, sender);
  return sender;
};

const findChannelName = async (client: SlackClient, channelId: string): Promise<string | undefined> => {
  const known = channelNames.get(channelId);
  if (known) {
    return known;
  }
  const { channel } = await client.conversations.info({ channel: channelId });
  if (channel?.name) {
    channelNames.set(channelId, channel.name);
  }
  return channel?.name;
};

const settled = async <T>(lookup: Promise<T>): Promise<T | undefined> => {
  try {
    return await lookup;
  } catch {
    return undefined;
  }
};

export const forgetSender = (userId: string) => {
  senders.delete(userId);
};

export const forgetChannelName = (channelId: string) => {
  channelNames.delete(channelId);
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
      const text = slackMessage.text as string;
      const sender = await findSender(client, slackMessage.user as string);
      const ids = slackMentionIds(text);
      const users = new Map<string, MentionedUser>();
      for (const userId of ids.users) {
        const mentioned = await settled(findSender(client, userId));
        if (mentioned) {
          users.set(userId, { nick: puppets.nickIn(room, mentioned), jid: puppets.jidFor(mentioned).split('/')[0] });
        }
      }
      const channels = new Map<string, string>();
      for (const channelId of ids.channels) {
        const name = await settled(findChannelName(client, channelId));
        if (name) {
          channels.set(channelId, name);
        }
      }
      const { body, mentions } = slackToXmpp(text, { users, channels });
      await puppets.speak(room, sender, body, mentions);
    } catch (error) {
      logger.error(error);
    }
  };
