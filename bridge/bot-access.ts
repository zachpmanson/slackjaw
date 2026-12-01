import type { BotEntry, BotScope, BotState } from './bot-store.js';
import type { BridgeLogger, Bridges } from './bridges.js';
import type { XmppRooms } from './xmpp-rooms.js';

export type BotRooms = Pick<XmppRooms, 'affiliationsIn' | 'grant' | 'inviteThroughRoom'>;

export type BotBridges = Pick<Bridges, 'bridgeOf' | 'activeChannels'>;

export type BotAccessOptions = {
  rooms: BotRooms;
  bridges: BotBridges;
  save: (state: BotState) => Promise<void>;
  notify: (channelId: string, text: string) => Promise<void>;
  logger: BridgeLogger;
};

export type BotSummary = {
  jid: string;
  scope: BotScope;
  createdBySlackjaw: boolean;
  fromConfig: boolean;
  rooms: string[];
};

export type ChannelAddition = 'added' | 'already';

export const accessNotice = (jid: string): string => `${jid} can now read this channel through the XMPP bridge.`;
export const standingAccessNotice = (jid: string): string => `${jid} can read this channel through the XMPP bridge.`;
export const removalNotice = (jid: string): string => `${jid} can no longer read this channel through the XMPP bridge.`;
export const inviteReason = (channelName: string): string => `slackjaw gave you access to Slack #${channelName}`;

const normalizeScope = (scope: BotScope): BotScope => (scope === 'all' ? 'all' : [...new Set(scope)].sort());

const covers = (entry: BotEntry, channelId: string): boolean =>
  entry.scope === 'all' || entry.scope.includes(channelId);

export class BotAccess {
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly state: BotState,
    private readonly options: BotAccessOptions,
  ) {}

  list(): BotSummary[] {
    return Object.keys(this.state.bots)
      .sort()
      .map((jid) => this.summaryOf(jid) as BotSummary);
  }

  get(jid: string): BotSummary | undefined {
    return this.summaryOf(jid);
  }

  seed(jids: readonly string[]): Promise<void> {
    return this.run(async () => {
      const wanted = new Set(jids);
      for (const jid of wanted) {
        const entry = this.state.bots[jid];
        if (entry) {
          entry.fromConfig = true;
          entry.scope = 'all';
        } else {
          this.state.bots[jid] = { scope: 'all', createdBySlackjaw: false, fromConfig: true, rooms: {} };
        }
      }
      for (const [jid, entry] of Object.entries(this.state.bots)) {
        if (entry.fromConfig && !wanted.has(jid)) {
          entry.fromConfig = false;
          entry.scope = [];
        }
      }
      await this.options.save(this.state);
    });
  }

  sync(): Promise<void> {
    return this.run(async () => {
      for (const channelId of this.options.bridges.activeChannels()) {
        await this.admitIn(channelId, this.botsCovering(channelId));
      }
      for (const jid of Object.keys(this.state.bots)) {
        await this.revokeUncovered(jid);
      }
    });
  }

  bridged(channelId: string): Promise<void> {
    return this.run(() => this.admitIn(channelId, this.botsCovering(channelId))).catch((error) =>
      this.options.logger.error(`Unable to give bots access to ${channelId}`, error),
    );
  }

  madePrivate(channelId: string): Promise<void> {
    return this.run(async () => {
      const bridge = this.options.bridges.bridgeOf(channelId);
      if (!bridge) return;
      for (const [jid, entry] of Object.entries(this.state.bots)) {
        if (entry.rooms[bridge.room]) {
          await this.tell(channelId, standingAccessNotice(jid));
        }
      }
    }).catch((error) => this.options.logger.error(`Unable to announce bots in ${channelId}`, error));
  }

  setScope(jid: string, scope: BotScope, createdBySlackjaw = false): Promise<void> {
    return this.run(async () => {
      const entry = this.state.bots[jid];
      if (entry) {
        entry.scope = normalizeScope(scope);
        entry.createdBySlackjaw ||= createdBySlackjaw;
      } else {
        this.state.bots[jid] = { scope: normalizeScope(scope), createdBySlackjaw, fromConfig: false, rooms: {} };
      }
      await this.options.save(this.state);
      await this.revokeUncovered(jid);
      await this.admitAll(jid);
    });
  }

  addChannel(jid: string, channelId: string): Promise<ChannelAddition> {
    return this.run(async () => {
      const entry = this.state.bots[jid];
      if (entry && covers(entry, channelId)) {
        await this.admitIn(channelId, [jid]);
        return 'already';
      }
      if (entry) {
        entry.scope = normalizeScope([...(entry.scope as string[]), channelId]);
      } else {
        this.state.bots[jid] = { scope: [channelId], createdBySlackjaw: false, fromConfig: false, rooms: {} };
      }
      await this.options.save(this.state);
      await this.admitIn(channelId, [jid]);
      return 'added';
    });
  }

  remove(jid: string): Promise<void> {
    return this.run(async () => {
      const entry = this.state.bots[jid];
      if (!entry) return;
      entry.scope = [];
      await this.options.save(this.state);
      await this.revokeUncovered(jid);
    });
  }

  forget(jid: string): Promise<void> {
    return this.run(async () => {
      const entry = this.state.bots[jid];
      if (!entry) return;
      entry.scope = [];
      await this.revokeUncovered(jid);
      delete this.state.bots[jid];
      await this.options.save(this.state);
    });
  }

  private summaryOf(jid: string): BotSummary | undefined {
    const entry = this.state.bots[jid];
    if (!entry) return undefined;
    return {
      jid,
      scope: entry.scope === 'all' ? 'all' : [...entry.scope],
      createdBySlackjaw: entry.createdBySlackjaw,
      fromConfig: entry.fromConfig,
      rooms: Object.keys(entry.rooms).sort(),
    };
  }

  private run<T>(task: () => Promise<T>): Promise<T> {
    const next = this.queue.then(task, task);
    this.queue = next.catch(() => undefined);
    return next;
  }

  private botsCovering(channelId: string): string[] {
    return Object.entries(this.state.bots)
      .filter(([, entry]) => covers(entry, channelId))
      .map(([jid]) => jid);
  }

  private async admitAll(jid: string): Promise<void> {
    const entry = this.state.bots[jid];
    if (!entry) return;
    const channels = entry.scope === 'all' ? this.options.bridges.activeChannels() : entry.scope;
    for (const channelId of channels) {
      await this.admitIn(channelId, [jid]);
    }
  }

  private async admitIn(channelId: string, jids: string[]): Promise<void> {
    const bridge = this.options.bridges.bridgeOf(channelId);
    if (!bridge || jids.length === 0) return;
    let affiliations: Map<string, string>;
    try {
      affiliations = await this.options.rooms.affiliationsIn(bridge.room);
    } catch (error) {
      this.options.logger.warn(`Unable to read the affiliations of ${bridge.room}`, error);
      return;
    }
    for (const jid of jids) {
      const entry = this.state.bots[jid];
      if (!entry) continue;
      const current = affiliations.get(jid);
      if (current === 'outcast') {
        this.options.logger.warn(`Left ${jid} out of ${bridge.room}: it is banned there`);
        continue;
      }
      const record = entry.rooms[bridge.room];
      try {
        let granted = record?.granted ?? false;
        if (!current) {
          await this.options.rooms.grant(bridge.room, jid, 'member');
          granted = true;
        }
        if (record && record.granted === granted) continue;
        entry.rooms[bridge.room] = { channel: channelId, granted };
        await this.options.save(this.state);
        if (record) continue;
        this.options.logger.info(`Gave ${jid} access to ${bridge.room}`);
        await this.options.rooms
          .inviteThroughRoom(bridge.room, jid, inviteReason(bridge.channelName))
          .catch((error) => this.options.logger.warn(`Unable to invite ${jid} to ${bridge.room}`, error));
        if (bridge.isPrivate) await this.tell(channelId, accessNotice(jid));
      } catch (error) {
        this.options.logger.warn(`Unable to make ${jid} a member of ${bridge.room}`, error);
      }
    }
  }

  private async revokeUncovered(jid: string): Promise<void> {
    const entry = this.state.bots[jid];
    if (!entry) return;
    for (const [room, record] of Object.entries(entry.rooms)) {
      if (covers(entry, record.channel)) continue;
      try {
        if (record.granted && (await this.options.rooms.affiliationsIn(room)).get(jid) === 'member') {
          await this.options.rooms.grant(room, jid, 'none');
        }
      } catch (error) {
        this.options.logger.warn(`Unable to take ${jid}'s membership of ${room} away`, error);
        continue;
      }
      delete entry.rooms[room];
      await this.options.save(this.state);
      this.options.logger.info(`Took ${jid}'s access to ${room} away`);
      const bridge = this.options.bridges.bridgeOf(record.channel);
      if (bridge?.isPrivate && bridge.room === room) await this.tell(record.channel, removalNotice(jid));
    }
    const isEmpty = Array.isArray(entry.scope) && entry.scope.length === 0 && Object.keys(entry.rooms).length === 0;
    if (isEmpty && !entry.createdBySlackjaw && !entry.fromConfig) {
      delete this.state.bots[jid];
      await this.options.save(this.state);
    }
  }

  private async tell(channelId: string, text: string): Promise<void> {
    await this.options
      .notify(channelId, text)
      .catch((error) => this.options.logger.warn(`Unable to tell ${channelId} about bot access`, error));
  }
}
