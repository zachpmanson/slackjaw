import type { App, Logger } from '@slack/bolt';
import { slackMentionIds, slackToXmpp } from '../../bridge/mentions.js';
import type { Puppets } from '../../bridge/puppets.js';
import { isOwnSlackMessage, type OwnSlackIdentity, type SlackMessage } from '../../bridge/relay.js';
import { SLACK_TOPIC_SUBTYPES, type SlackTopics, type Topics } from '../../bridge/topics.js';
import type { XmppFormat } from '../../bridge/xmpp-format.js';
import { findChannelName, findSender, settled } from '../messages/relay-to-xmpp.js';

type SlackClient = App['client'];

type TopicMessage = SlackMessage & { topic?: string };

export const slackTopics = (client: SlackClient): SlackTopics => ({
  topicOf: async (channelId) => {
    const { channel } = await client.conversations.info({ channel: channelId });
    return { topic: channel?.topic?.value, purpose: channel?.purpose?.value };
  },
  setTopic: async (channelId, topic) => {
    await client.conversations.setTopic({ channel: channelId, topic });
  },
});

export const slackTopicToXmpp =
  (client: SlackClient, puppets: Pick<Puppets, 'nickIn' | 'jidFor'>, format?: XmppFormat) =>
  async (text: string, room: string): Promise<string> => {
    const ids = slackMentionIds(text);
    const users = new Map<string, { nick: string; jid: string }>();
    for (const userId of ids.users) {
      const sender = await settled(findSender(client, userId));
      if (sender) {
        users.set(userId, { nick: puppets.nickIn(room, sender), jid: puppets.jidFor(sender).split('/')[0] });
      }
    }
    const channels = new Map<string, string>();
    for (const channelId of ids.channels) {
      const name = await settled(findChannelName(client, channelId));
      if (name) {
        channels.set(channelId, name);
      }
    }
    return slackToXmpp(text, { users, channels, format }).body;
  };

type TopicEvent = { event: unknown; logger: Pick<Logger, 'error'> };

export const relayTopicToXmpp =
  (topics: Pick<Topics, 'fromSlack'>, own: OwnSlackIdentity) =>
  async ({ event, logger }: TopicEvent): Promise<void> => {
    const message = event as TopicMessage;
    if (!SLACK_TOPIC_SUBTYPES.has(message.subtype ?? '') || isOwnSlackMessage(message, own)) {
      return;
    }
    const topic = message.subtype?.endsWith('_topic') ? message.topic?.trim() : undefined;
    try {
      await topics.fromSlack(message.channel, topic ? { topic } : undefined);
    } catch (error) {
      logger.error(`Unable to copy the topic of ${message.channel} to its room`, error);
    }
  };

const register = (app: App, topics: Pick<Topics, 'fromSlack'>, own: OwnSlackIdentity) => {
  app.event('message', relayTopicToXmpp(topics, own));
};

export default { register };
