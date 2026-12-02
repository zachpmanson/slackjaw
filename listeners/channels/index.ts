import type { App, Logger } from '@slack/bolt';
import type { Bridges } from '../../bridge/bridges.js';
import type { Puppets } from '../../bridge/puppets.js';
import type { Topics } from '../../bridge/topics.js';
import { visibilityAfterConversion } from '../../bridge/visibility.js';
import { findSender } from '../messages/relay-to-xmpp.js';

type SlackClient = App['client'];

type ChannelTopics = Pick<Topics, 'reconcile'>;

const noTopics: ChannelTopics = { reconcile: async () => {} };

const bridgeCurrentChannel = async (
  client: SlackClient,
  bridges: Bridges,
  channelId: string,
  topics: ChannelTopics = noTopics,
) => {
  const { channel } = await client.conversations.info({ channel: channelId });
  if (!channel?.id || !channel.name || channel.is_archived) {
    return;
  }
  await bridges.ensureBridged({
    id: channel.id,
    name: channel.name,
    isPrivate: typeof channel.is_private === 'boolean' ? channel.is_private : undefined,
  });
  await topics.reconcile(channel.id, { topic: channel.topic?.value, purpose: channel.purpose?.value });
};

const logFailure = async (logger: Logger, action: string, task: () => Promise<void>) => {
  try {
    await task();
  } catch (error) {
    logger.error(`Unable to ${action}`, error);
  }
};

const register = (
  app: App,
  bridges: Bridges,
  puppets: Puppets,
  botUserId: string,
  topics: ChannelTopics = noTopics,
) => {
  app.event('member_joined_channel', async ({ event, client, logger }) => {
    if (event.user !== botUserId) {
      return;
    }
    await logFailure(logger, `bridge ${event.channel}`, () =>
      bridgeCurrentChannel(client, bridges, event.channel, topics),
    );
  });

  app.event('member_left_channel', async ({ event, client, logger }) => {
    if (event.user === botUserId) {
      await logFailure(logger, `leave ${event.channel}`, () => bridges.deactivate(event.channel, 'left'));
      return;
    }
    const room = bridges.privateRoomFor(event.channel);
    if (!room) {
      return;
    }
    await logFailure(logger, `remove ${event.user} from ${room}`, async () => {
      await puppets.removeFrom(room, await findSender(client, event.user));
    });
  });

  app.event('message', async ({ event, logger }) => {
    const isPrivate = visibilityAfterConversion((event as { subtype?: string }).subtype);
    if (isPrivate === undefined) {
      return;
    }
    await logFailure(logger, `convert ${event.channel}`, () => bridges.setVisibility(event.channel, isPrivate));
  });

  app.event('channel_created', async ({ event, client, logger }) => {
    await logFailure(logger, `join new channel ${event.channel.id}`, async () => {
      await client.conversations.join({ channel: event.channel.id });
      await bridgeCurrentChannel(client, bridges, event.channel.id, topics);
    });
  });

  app.event('channel_rename', async ({ event, logger }) => {
    await logFailure(logger, `rename ${event.channel.id}`, () => bridges.rename(event.channel));
  });
  app.event('group_rename', async ({ event, logger }) => {
    await logFailure(logger, `rename ${event.channel.id}`, () => bridges.rename(event.channel));
  });

  app.event('channel_archive', async ({ event, logger }) => {
    await logFailure(logger, `archive ${event.channel}`, () => bridges.deactivate(event.channel, 'archived'));
  });
  app.event('group_archive', async ({ event, logger }) => {
    await logFailure(logger, `archive ${event.channel}`, () => bridges.deactivate(event.channel, 'archived'));
  });

  app.event('channel_unarchive', async ({ event, client, logger }) => {
    await logFailure(logger, `unarchive ${event.channel}`, async () => {
      await client.conversations.join({ channel: event.channel });
      await bridgeCurrentChannel(client, bridges, event.channel, topics);
    });
  });
  app.event('group_unarchive', async ({ event, client, logger }) => {
    await logFailure(logger, `unarchive ${event.channel}`, () =>
      bridgeCurrentChannel(client, bridges, event.channel, topics),
    );
  });

  app.event('channel_left', async ({ event, logger }) => {
    await logFailure(logger, `leave ${event.channel}`, () => bridges.deactivate(event.channel, 'left'));
  });
  app.event('group_left', async ({ event, logger }) => {
    await logFailure(logger, `leave ${event.channel}`, () => bridges.deactivate(event.channel, 'left'));
  });

  app.event('channel_deleted', async ({ event, logger }) => {
    await logFailure(logger, `delete ${event.channel}`, () => bridges.deactivate(event.channel, 'deleted'));
  });
  app.event('group_deleted', async ({ event, logger }) => {
    await logFailure(logger, `delete ${event.channel}`, () => bridges.deactivate(event.channel, 'deleted'));
  });
};

export default { register };
