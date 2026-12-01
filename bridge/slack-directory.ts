import type { App } from '@slack/bolt';
import type { ChannelInfo, SlackDirectory } from './reconcile.js';

type SlackClient = App['client'];

type ListedChannel = {
  id?: string;
  name?: string;
  is_archived?: boolean;
  is_member?: boolean;
  is_private?: boolean;
};

const collectChannels = async (
  client: SlackClient,
  method: string,
  options: Record<string, unknown>,
  alwaysMember: boolean,
  listsOnlyPublic: boolean,
): Promise<ChannelInfo[]> => {
  const channels: ChannelInfo[] = [];
  for await (const page of client.paginate(method, { ...options, limit: 200 })) {
    for (const channel of (page as { channels?: ListedChannel[] }).channels ?? []) {
      if (!channel.id || !channel.name) {
        continue;
      }
      channels.push({
        id: channel.id,
        name: channel.name,
        isArchived: !!channel.is_archived,
        isMember: alwaysMember || !!channel.is_member,
        isPrivate: typeof channel.is_private === 'boolean' ? channel.is_private : listsOnlyPublic ? false : undefined,
      });
    }
  }
  return channels;
};

export const slackDirectory = (client: SlackClient): SlackDirectory => ({
  listPublicChannels: () =>
    collectChannels(client, 'conversations.list', { types: 'public_channel', exclude_archived: true }, false, true),
  listMemberChannels: () =>
    collectChannels(
      client,
      'users.conversations',
      { types: 'public_channel,private_channel', exclude_archived: false },
      true,
      false,
    ),
  join: async (channelId) => {
    await client.conversations.join({ channel: channelId });
  },
});
