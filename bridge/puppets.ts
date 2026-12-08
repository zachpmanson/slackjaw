import type { Element } from '@xmpp/xml';
import type { BridgeLogger } from './bridges.js';
import type { XmppMention } from './mentions.js';
import type { XmppRooms } from './xmpp-rooms.js';

export type SlackSender = {
  userId: string;
  botId?: string;
  username?: string;
  displayName?: string;
  avatarUrl?: string;
};

export type PuppetRooms = Pick<
  XmppRooms,
  'joinAs' | 'isPresent' | 'occupantsIn' | 'grant' | 'send' | 'sendFile' | 'leaveAs' | 'react'
>;

export type PhotoHashes = (sender: SlackSender) => Promise<string | undefined>;

export type SlackUsersInRoom = {
  byNick: ReadonlyMap<string, string>;
  byJid: ReadonlyMap<string, string>;
};

const VALID_LOCALPART = /^[a-z0-9][a-z0-9._-]{0,63}$/;

export const puppetLocalpart = ({ userId, username, botId }: SlackSender): string => {
  if (botId) {
    return `bot-${botId.toLowerCase()}`;
  }
  const name = username?.toLowerCase();
  return name && VALID_LOCALPART.test(name) ? name : userId.toLowerCase();
};

export const puppetNick = ({ userId, username, displayName }: SlackSender): string =>
  displayName?.trim() || username?.trim() || userId;

const bare = (jid: string): string => jid.split('/')[0].toLowerCase();

export class Puppets {
  private readonly entered = new Map<string, { nick: string; photoHash?: string }>();
  private readonly queues = new Map<string, Promise<void>>();
  private readonly userIds = new Map<string, string>();
  private readonly bots = new Map<string, SlackSender>();
  private readonly photoHashes = new Map<string, string>();

  constructor(
    private readonly rooms: PuppetRooms,
    private readonly domain: string,
    private readonly logger: BridgeLogger,
    private readonly photoHashFor: PhotoHashes = async () => undefined,
  ) {}

  jidFor(sender: SlackSender): string {
    return `${puppetLocalpart(sender)}@${this.domain}/slackjaw`;
  }

  nickIn(room: string, sender: SlackSender): string {
    return this.rooms.occupantsIn(room).get(this.jidFor(sender)) ?? puppetNick(sender);
  }

  slackBotFor(jid: string): SlackSender | undefined {
    return this.bots.get(bare(jid));
  }

  slackUserFor(jid: string): string | undefined {
    return this.userIds.get(bare(jid));
  }

  slackUsersIn(room: string): SlackUsersInRoom {
    const byNick = new Map<string, string>();
    for (const [jid, nick] of this.rooms.occupantsIn(room)) {
      const userId = this.userIds.get(bare(jid));
      if (userId) {
        byNick.set(nick, userId);
      }
    }
    return { byNick, byJid: this.userIds };
  }

  addressesOfSlackUsersIn(room: string, userIds: readonly string[]): string[] {
    const wanted = new Set(userIds);
    return [...this.rooms.occupantsIn(room).keys()].map(bare).filter((jid) => wanted.has(this.userIds.get(jid) ?? ''));
  }

  speak(
    room: string,
    sender: SlackSender,
    body: string,
    mentions: XmppMention[] = [],
    extra: Element[] = [],
    id?: string,
  ): Promise<string | undefined> {
    return this.sendAs(room, sender, (jid) => this.rooms.send(room, jid, body, mentions, extra, id));
  }

  shareFile(
    room: string,
    sender: SlackSender,
    url: string,
    extra: Element[] = [],
    desc?: string,
  ): Promise<string | undefined> {
    return this.sendAs(room, sender, (jid) => this.rooms.sendFile(room, jid, url, extra, desc));
  }

  private sendAs(
    room: string,
    sender: SlackSender,
    send: (jid: string) => Promise<string | undefined>,
  ): Promise<string | undefined> {
    const jid = this.jidFor(sender);
    if (sender.botId) {
      this.bots.set(bare(jid), sender);
    } else {
      this.userIds.set(bare(jid), sender.userId);
    }
    const sent = this.enqueue(room, jid, async () => {
      await this.enter(room, jid, puppetNick(sender));
      return send(jid);
    });
    this.refreshPhoto(jid, sender);
    return sent;
  }

  removeFrom(room: string, sender: SlackSender): Promise<void> {
    const jid = this.jidFor(sender);
    return this.enqueue(room, jid, async () => {
      this.entered.delete(`${room} ${jid}`);
      await this.rooms.leaveAs(room, jid);
      await this.rooms.grant(room, bare(jid), 'none');
    });
  }

  async react(
    room: string,
    sender: SlackSender,
    messageId: string,
    reactions: string[],
    extra: Element[] = [],
  ): Promise<void> {
    await this.sendAs(room, sender, async (jid) => {
      await this.rooms.react(room, jid, messageId, reactions, extra);
      return undefined;
    });
  }

  private refreshPhoto(jid: string, sender: SlackSender) {
    this.photoHashFor(sender)
      .then((photoHash) => {
        if (!photoHash || this.photoHashes.get(bare(jid)) === photoHash) {
          return;
        }
        this.photoHashes.set(bare(jid), photoHash);
        for (const [key, { nick }] of this.entered) {
          const [room, enteredJid] = key.split(' ');
          if (enteredJid === jid && this.rooms.isPresent(room, jid)) {
            this.enqueue(room, jid, () => this.enter(room, jid, nick)).catch((error) =>
              this.logger.warn(`Unable to update the avatar of ${jid} in ${room}`, error),
            );
          }
        }
      })
      .catch((error) => this.logger.warn(`Unable to find the avatar of ${jid}`, error));
  }

  private enqueue<T>(room: string, jid: string, task: () => Promise<T>): Promise<T> {
    const key = `${room} ${jid}`;
    const previous = this.queues.get(key) ?? Promise.resolve();
    const next = previous.then(task, task);
    const settled = next.then(
      () => undefined,
      () => undefined,
    );
    this.queues.set(key, settled);
    settled.then(() => {
      if (this.queues.get(key) === settled) {
        this.queues.delete(key);
      }
    });
    return next;
  }

  private async enter(room: string, jid: string, nick: string): Promise<void> {
    const key = `${room} ${jid}`;
    const photoHash = this.photoHashes.get(bare(jid));
    const entered = this.entered.get(key);
    const present = this.rooms.isPresent(room, jid);
    if (present && entered?.nick === nick && entered.photoHash === photoHash) {
      return;
    }
    if (!present) {
      try {
        await this.rooms.grant(room, bare(jid), 'member');
      } catch (error) {
        this.logger.warn(`Unable to make ${jid} a member of ${room}`, error);
      }
    }
    const outcome = await this.rooms.joinAs(room, jid, nick, photoHash);
    if (outcome === 'refused') {
      throw new Error(`XMPP room ${room} refused ${jid}`);
    }
    this.entered.set(key, { nick, photoHash });
  }
}
