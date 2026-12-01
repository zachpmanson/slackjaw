import type { BridgeLogger } from './bridges.js';
import type { XmppRooms } from './xmpp-rooms.js';

export type SlackSender = {
  userId: string;
  username?: string;
  displayName?: string;
};

export type PuppetRooms = Pick<XmppRooms, 'joinAs' | 'isPresent' | 'grant' | 'send'>;

const VALID_LOCALPART = /^[a-z0-9][a-z0-9._-]{0,63}$/;

export const puppetLocalpart = ({ userId, username }: SlackSender): string => {
  const name = username?.toLowerCase();
  return name && VALID_LOCALPART.test(name) ? name : userId.toLowerCase();
};

export const puppetNick = ({ userId, username, displayName }: SlackSender): string =>
  displayName?.trim() || username?.trim() || userId;

export class Puppets {
  private readonly nicks = new Map<string, string>();
  private readonly queues = new Map<string, Promise<void>>();

  constructor(
    private readonly rooms: PuppetRooms,
    private readonly domain: string,
    private readonly logger: BridgeLogger,
  ) {}

  jidFor(sender: SlackSender): string {
    return `${puppetLocalpart(sender)}@${this.domain}/slackjaw`;
  }

  speak(room: string, sender: SlackSender, body: string): Promise<void> {
    const jid = this.jidFor(sender);
    const key = `${room} ${jid}`;
    const previous = this.queues.get(key) ?? Promise.resolve();
    const task = async () => {
      await this.enter(room, jid, puppetNick(sender));
      await this.rooms.send(room, jid, body);
    };
    const next = previous.then(task, task);
    const settled = next.catch(() => undefined);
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
    if (this.rooms.isPresent(room, jid) && this.nicks.get(key) === nick) {
      return;
    }
    if (!this.rooms.isPresent(room, jid)) {
      try {
        await this.rooms.grant(room, jid.split('/')[0], 'member');
      } catch (error) {
        this.logger.warn(`Unable to make ${jid} a member of ${room}`, error);
      }
    }
    const outcome = await this.rooms.joinAs(room, jid, nick);
    if (outcome === 'refused') {
      throw new Error(`XMPP room ${room} refused ${jid}`);
    }
    this.nicks.set(key, nick);
  }
}
