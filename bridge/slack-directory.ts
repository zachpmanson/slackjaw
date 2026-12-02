import type { App } from '@slack/bolt';
import type { ChannelInfo, SlackDirectory } from './reconcile.js';

type SlackClient = App['client'];

type ListedChannel = {
  id?: string;
  name?: string;
  is_archived?: boolean;
  is_member?: boolean;
  is_private?: boolean;
  topic?: { value?: string };
  purpose?: { value?: string };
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
        isArchived: typeof channel.is_archived === 'boolean' ? channel.is_archived : undefined,
        isMember: alwaysMember || !!channel.is_member,
        isPrivate: typeof channel.is_private === 'boolean' ? channel.is_private : listsOnlyPublic ? false : undefined,
        ...(channel.topic?.value !== undefined ? { topic: channel.topic.value } : {}),
        ...(channel.purpose?.value !== undefined ? { purpose: channel.purpose.value } : {}),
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
