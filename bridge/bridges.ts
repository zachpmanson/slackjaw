import type { LegacyBridge } from './config.js';
import { roomCandidates } from './room-names.js';
import type { BridgeEntry, BridgeState, BridgeStatus } from './state-store.js';
import { describeVisibility, visibilityConfiguration } from './visibility.js';
import type { XmppRooms } from './xmpp-rooms.js';

export type SlackChannelRef = {
  id: string;
  name: string;
};

export type SlackChannel = SlackChannelRef & {
  isPrivate?: boolean;
};

export type ActiveBridge = {
  room: string;
  channelName: string;
  isPrivate: boolean;
};

export type RoomControl = Pick<
  XmppRooms,
  'join' | 'configure' | 'grant' | 'grantOwner' | 'invite' | 'leave' | 'occupantsIn'
>;

export type BridgeLogger = {
  info: (...messages: unknown[]) => void;
  warn: (...messages: unknown[]) => void;
  error: (...messages: unknown[]) => void;
};

export type BridgeOptions = {
  mucService: string;
  roomOwners: string[];
  logger: BridgeLogger;
  invalidatePublicRooms?: () => Promise<void>;
  onBridged?: (channelId: string) => void;
  onMadePrivate?: (channelId: string) => void;
};

export const roomConfiguration = (channelName: string, isPrivate: boolean): Record<string, string> => ({
  'muc#roomconfig_roomname': `#${channelName}`,
  'muc#roomconfig_persistentroom': '1',
  ...visibilityConfiguration(isPrivate),
});

const isPrivateOrUnknown = (entry: BridgeEntry): boolean => entry.isPrivate ?? true;

export class Bridges {
  private readonly queues = new Map<string, Promise<void>>();

  constructor(
    private readonly state: BridgeState,
    private readonly save: (state: BridgeState) => Promise<void>,
    private readonly rooms: RoomControl,
    private readonly options: BridgeOptions,
  ) {}

  roomFor(channelId: string): string | undefined {
    const entry = this.state.bridges[channelId];
    return entry?.status === 'active' ? entry.room : undefined;
  }

  channelFor(room: string): string | undefined {
    return Object.entries(this.state.bridges).find(
      ([, entry]) => entry.status === 'active' && entry.room === room,
    )?.[0];
  }

  privateRoomFor(channelId: string): string | undefined {
    const entry = this.state.bridges[channelId];
    return entry?.status === 'active' && entry.managed && entry.isPrivate === true ? entry.room : undefined;
  }

  managedRoomFor(channelId: string): string | undefined {
    const entry = this.state.bridges[channelId];
    return entry?.status === 'active' && entry.managed ? entry.room : undefined;
  }

  bridgeOf(channelId: string): ActiveBridge | undefined {
    const entry = this.state.bridges[channelId];
    return entry?.status === 'active'
      ? { room: entry.room, channelName: entry.channelName, isPrivate: isPrivateOrUnknown(entry) }
      : undefined;
  }

  status(channelId: string): BridgeStatus | undefined {
    return this.state.bridges[channelId]?.status;
  }

  activeChannels(): string[] {
    return Object.entries(this.state.bridges)
      .filter(([, entry]) => entry.status === 'active')
      .map(([channelId]) => channelId);
  }

  async adoptLegacy({ channel, room }: LegacyBridge): Promise<void> {
    const entry = this.state.bridges[channel];
    if (entry) {
      if (entry.room !== room) {
        throw new Error(`XMPP_ROOM ${room} does not match the recorded room ${entry.room} for ${channel}`);
      }
      return;
    }
    const holder = this.channelHolding(room);
    if (holder) {
      throw new Error(`XMPP_ROOM ${room} is already bridged to ${holder}`);
    }
    this.state.bridges[channel] = { room, channelName: channel, managed: false, status: 'active' };
    await this.save(this.state);
  }

  async joinActiveRooms(): Promise<void> {
    for (const channelId of this.activeChannels()) {
      await this.serialize(channelId, () => this.enter(this.state.bridges[channelId]));
    }
  }

  publicRoomFor(channelId: string): string | undefined {
    const entry = this.state.bridges[channelId];
    return !this.queues.has(channelId) && entry?.status === 'active' && entry.managed && entry.isPrivate === false
      ? entry.room
      : undefined;
  }

  ensureBridged(channel: SlackChannel): Promise<void> {
    return this.serialize(channel.id, async () => {
      if (channel.isPrivate !== false && this.state.bridges[channel.id]?.isPrivate === false) {
        await this.invalidatePublicRooms();
      }
      await this.bridge(channel);
    });
  }

  setVisibility(channelId: string, isPrivate: boolean): Promise<void> {
    return this.serialize(channelId, async () => {
      const entry = this.state.bridges[channelId];
      if (entry) {
        if (isPrivate) await this.invalidatePublicRooms();
        await this.applyVisibility(entry, isPrivate);
      }
    });
  }

  rename(channel: SlackChannelRef): Promise<void> {
    return this.serialize(channel.id, async () => {
      const entry = this.state.bridges[channel.id];
      if (!entry || entry.channelName === channel.name) {
        return;
      }
      entry.channelName = channel.name;
      await this.save(this.state);
      if (entry.managed && entry.status === 'active') {
        await this.rooms.configure(entry.room, { 'muc#roomconfig_roomname': `#${channel.name}` });
      }
    });
  }

  deactivate(channelId: string, status: Exclude<BridgeStatus, 'active'>): Promise<void> {
    return this.serialize(channelId, async () => {
      const entry = this.state.bridges[channelId];
      if (!entry || entry.status === status) {
        return;
      }
      const wasActive = entry.status === 'active';
      if (wasActive && entry.isPrivate === false) await this.invalidatePublicRooms();
      entry.status = status;
      await this.save(this.state);
      if (wasActive) {
        await this.rooms.leave(entry.room);
        this.options.logger.info(`Stopped bridging ${channelId} (${status}); kept ${entry.room}`);
      }
    });
  }

  private async invalidatePublicRooms(): Promise<void> {
    await this.options
      .invalidatePublicRooms?.()
      .catch((error) => this.options.logger.error('Unable to invalidate the public-room feed', error));
  }

  private serialize(channelId: string, task: () => Promise<void>): Promise<void> {
    const previous = this.queues.get(channelId) ?? Promise.resolve();
    const next = previous.then(task, task);
    const settled = next.catch(() => undefined);
    this.queues.set(channelId, settled);
    settled.then(() => {
      if (this.queues.get(channelId) === settled) {
        this.queues.delete(channelId);
      }
    });
    return next;
  }

  private channelHolding(room: string): string | undefined {
    return Object.entries(this.state.bridges).find(([, entry]) => entry.room === room)?.[0];
  }

  private async bridge(channel: SlackChannel): Promise<void> {
    const entry = this.state.bridges[channel.id];
    if (entry && entry.status !== 'active') {
      entry.status = 'active';
      entry.channelName = channel.name;
      if (channel.isPrivate !== undefined) {
        entry.isPrivate = channel.isPrivate;
      }
      await this.save(this.state);
      await this.enter(entry);
      this.options.logger.info(`Resumed bridging #${channel.name} (${channel.id}) <-> ${entry.room}`);
      this.options.onBridged?.(channel.id);
    }
    if (entry) {
      if (channel.isPrivate !== undefined) {
        await this.applyVisibility(entry, channel.isPrivate);
      }
      return;
    }
    for (const room of roomCandidates(channel.id, channel.name, this.options.mucService)) {
      if (this.channelHolding(room)) {
        continue;
      }
      const outcome = await this.rooms.join(room);
      if (outcome === 'created') {
        this.state.bridges[channel.id] = {
          room,
          channelName: channel.name,
          managed: true,
          status: 'active',
          isPrivate: channel.isPrivate,
        };
        await this.save(this.state);
        await this.setUpRoom(room, channel.name, channel.isPrivate ?? true);
        this.options.logger.info(`Bridging #${channel.name} (${channel.id}) <-> new room ${room}`);
        this.options.onBridged?.(channel.id);
        return;
      }
      if (outcome === 'joined') {
        await this.rooms.leave(room);
      }
    }
    throw new Error(`No free XMPP room for #${channel.name} (${channel.id})`);
  }

  private async enter(entry: BridgeEntry): Promise<void> {
    const outcome = await this.rooms.join(entry.room);
    if (outcome === 'refused') {
      this.options.logger.error(`Unable to join bridged XMPP room ${entry.room}`);
      return;
    }
    if (outcome === 'created') {
      this.options.logger.warn(`Bridged XMPP room ${entry.room} was gone and has been created again`);
      await this.setUpRoom(entry.room, entry.channelName, isPrivateOrUnknown(entry));
      const channelId = this.channelHolding(entry.room);
      if (channelId) this.options.onBridged?.(channelId);
    }
  }

  private async applyVisibility(entry: BridgeEntry, isPrivate: boolean): Promise<void> {
    const madePrivate = entry.isPrivate === false && isPrivate;
    if (entry.isPrivate !== isPrivate) {
      entry.isPrivate = isPrivate;
      await this.save(this.state);
    }
    if (madePrivate && entry.status === 'active') {
      const channelId = this.channelHolding(entry.room);
      if (channelId) this.options.onMadePrivate?.(channelId);
    }
    if (entry.status !== 'active') {
      return;
    }
    if (!entry.managed) {
      this.options.logger.info(
        `Left ${entry.room} as it is: the bridge does not manage XMPP_ROOM, though its channel is ${isPrivate ? 'private' : 'public'}`,
      );
      return;
    }
    if (isPrivate) {
      await this.keepPuppetsAsMembers(entry.room);
    }
    if (await this.rooms.configure(entry.room, visibilityConfiguration(isPrivate))) {
      this.options.logger.info(`Made ${entry.room} ${describeVisibility(isPrivate)} to match #${entry.channelName}`);
    }
  }

  private async keepPuppetsAsMembers(room: string): Promise<void> {
    for (const jid of this.rooms.occupantsIn(room).keys()) {
      const bare = jid.split('/')[0];
      if (!bare.includes('@')) {
        continue;
      }
      try {
        await this.rooms.grant(room, bare, 'member');
      } catch (error) {
        this.options.logger.warn(`Unable to keep ${bare} a member of ${room}`, error);
      }
    }
  }

  private async setUpRoom(room: string, channelName: string, isPrivate: boolean): Promise<void> {
    await this.rooms.configure(room, roomConfiguration(channelName, isPrivate));
    for (const owner of this.options.roomOwners) {
      await this.rooms.grantOwner(room, owner);
      await this.rooms.invite(room, owner, `Slack #${channelName}`);
    }
  }
}
