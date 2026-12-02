import type { BridgeLogger, Bridges } from './bridges.js';

export type ChannelInfo = {
  id: string;
  name: string;
  isArchived: boolean | undefined;
  isMember: boolean;
  isPrivate?: boolean;
  topic?: string;
  purpose?: string;
};

export type SlackDirectory = {
  listPublicChannels: () => Promise<ChannelInfo[]>;
  listMemberChannels: () => Promise<ChannelInfo[]>;
  join: (channelId: string) => Promise<void>;
};

const REMOVED_STATUSES = new Set(['left', 'deleted']);

export const reconcile = async (
  bridges: Bridges,
  slack: SlackDirectory,
  logger: BridgeLogger,
  onBridged: (channel: ChannelInfo) => Promise<void> = async () => {},
): Promise<void> => {
  for (const channel of await slack.listPublicChannels()) {
    if (channel.isMember || channel.isArchived || REMOVED_STATUSES.has(bridges.status(channel.id) ?? '')) {
      continue;
    }
    try {
      await slack.join(channel.id);
    } catch (error) {
      logger.warn(`Unable to join #${channel.name} (${channel.id})`, error);
    }
  }

  const members = await slack.listMemberChannels();
  for (const channel of members) {
    try {
      if (channel.isArchived) {
        await bridges.deactivate(channel.id, 'archived');
      } else {
        await bridges.ensureBridged(channel);
      }
    } catch (error) {
      logger.error(`Unable to bridge #${channel.name} (${channel.id})`, error);
      continue;
    }
    if (!channel.isArchived) {
      await onBridged(channel).catch((error) =>
        logger.warn(`Unable to catch up with #${channel.name} (${channel.id})`, error),
      );
    }
  }

  const memberIds = new Set(members.map((channel) => channel.id));
  for (const channelId of bridges.activeChannels()) {
    if (!memberIds.has(channelId)) {
      await bridges.deactivate(channelId, 'left');
    }
  }
};
