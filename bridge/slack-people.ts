import type { App } from '@slack/bolt';
import { slackAvatarUrl } from './avatars.js';
import { puppetLocalpart, type SlackSender } from './puppets.js';

type SlackClient = App['client'];

export type ListPeople = () => Promise<SlackSender[]>;

type ListedUser = {
  id?: string;
  name?: string;
  deleted?: boolean;
  is_bot?: boolean;
  is_admin?: boolean;
  is_owner?: boolean;
  real_name?: string;
  profile?: { display_name?: string; image_72?: string; image_192?: string; image_512?: string };
};

const SLACKBOT = 'USLACKBOT';
const REFRESH_AFTER_MISS_MS = 60_000;

export const listSlackPeople =
  (client: SlackClient): ListPeople =>
  async () => {
    const people: SlackSender[] = [];
    for await (const page of client.paginate('users.list', { limit: 200 })) {
      for (const user of (page as { members?: ListedUser[] }).members ?? []) {
        if (!user.id || user.deleted || user.is_bot || user.id === SLACKBOT) {
          continue;
        }
        people.push({
          userId: user.id,
          username: user.name,
          displayName: user.profile?.display_name || user.real_name,
          avatarUrl: slackAvatarUrl(user.profile),
        });
      }
    }
    return people;
  };

export const listWorkspaceAdmins = (client: SlackClient) => async (): Promise<string[]> => {
  const admins: string[] = [];
  for await (const page of client.paginate('users.list', { limit: 200 })) {
    for (const user of (page as { members?: ListedUser[] }).members ?? []) {
      if (user.id && !user.deleted && !user.is_bot && (user.is_admin || user.is_owner)) {
        admins.push(user.id);
      }
    }
  }
  return admins;
};

export class SlackPeople {
  private byLocalpart = new Map<string, SlackSender>();
  private userIdsByJid = new Map<string, string>();
  private loadedAt?: number;
  private loading?: Promise<void>;

  constructor(
    private readonly list: ListPeople,
    private readonly domain: string,
    private readonly now: () => number = Date.now,
  ) {}

  async find(localpart: string): Promise<SlackSender | undefined> {
    const wanted = localpart.toLowerCase();
    const known = this.byLocalpart.get(wanted);
    if (known) {
      return known;
    }
    if (this.loadedAt === undefined || this.now() - this.loadedAt >= REFRESH_AFTER_MISS_MS) {
      await this.refresh();
    }
    return this.byLocalpart.get(wanted);
  }

  userFor(jid: string): string | undefined {
    return this.userIdsByJid.get(jid.split('/')[0].toLowerCase());
  }

  byJid(): ReadonlyMap<string, string> {
    return this.userIdsByJid;
  }

  forget() {
    this.loadedAt = undefined;
  }

  private refresh(): Promise<void> {
    this.loading ??= this.list()
      .then((people) => {
        this.byLocalpart = new Map(people.map((person) => [puppetLocalpart(person), person]));
        this.userIdsByJid = new Map(
          [...this.byLocalpart].map(([localpart, person]) => [`${localpart}@${this.domain}`, person.userId]),
        );
        this.loadedAt = this.now();
      })
      .finally(() => {
        this.loading = undefined;
      });
    return this.loading;
  }
}
