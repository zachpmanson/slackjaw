import type { App } from '@slack/bolt';
import type { BridgeLogger } from './bridges.js';

export type UserGroup = {
  id: string;
  handle: string;
  users: readonly string[];
};

export type ListUserGroups = () => Promise<UserGroup[]>;

const MAX_AGE_MS = 10 * 60_000;

export class UserGroups {
  private groups: readonly UserGroup[] = [];
  private fetchedAt = Number.NEGATIVE_INFINITY;
  private refreshing?: Promise<void>;

  constructor(
    private readonly list: ListUserGroups,
    private readonly logger: BridgeLogger,
    private readonly clock: () => number = Date.now,
    private readonly maxAgeMs: number = MAX_AGE_MS,
  ) {}

  async current(): Promise<readonly UserGroup[]> {
    if (this.clock() - this.fetchedAt >= this.maxAgeMs) {
      this.refreshing ??= this.refresh().finally(() => {
        this.refreshing = undefined;
      });
      await this.refreshing;
    }
    return this.groups;
  }

  async handles(): Promise<ReadonlyMap<string, string>> {
    return new Map((await this.current()).map((group) => [group.handle.toLowerCase(), group.id]));
  }

  async byId(): Promise<ReadonlyMap<string, UserGroup>> {
    return new Map((await this.current()).map((group) => [group.id, group]));
  }

  private async refresh() {
    try {
      this.groups = await this.list();
    } catch (error) {
      this.logger.warn('Unable to list Slack user groups', error);
    }
    this.fetchedAt = this.clock();
  }
}

type ListedGroup = { id?: string; handle?: string; users?: string[] };

export const listSlackUserGroups =
  (client: App['client']): ListUserGroups =>
  async () => {
    const { usergroups } = await client.usergroups.list({ include_users: true });
    return ((usergroups ?? []) as ListedGroup[]).flatMap((group) =>
      group.id && group.handle ? [{ id: group.id, handle: group.handle, users: group.users ?? [] }] : [],
    );
  };
