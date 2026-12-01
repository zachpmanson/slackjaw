import { xml } from '@xmpp/component';
import type { Element } from '@xmpp/xml';

export type RoomSubject = {
  room: string;
  nick?: string;
  subject: string;
};

export const readRoomSubject = (stanza: Element): RoomSubject | null => {
  if (!stanza.is('message') || stanza.attrs.type !== 'groupchat') {
    return null;
  }
  const subject = stanza.getChild('subject');
  if (!subject || stanza.getChild('body')) {
    return null;
  }
  const from = String(stanza.attrs.from ?? '');
  const slash = from.indexOf('/');
  const room = (slash === -1 ? from : from.slice(0, slash)).toLowerCase();
  const nick = slash === -1 ? '' : from.slice(slash + 1);
  return { room, ...(nick ? { nick } : {}), subject: subject.text() };
};

export const subjectMessage = (from: string, room: string, subject: string): Element =>
  xml('message', { from, to: room, type: 'groupchat' }, xml('subject', {}, subject));

export class RoomSubjects {
  private readonly subjects = new Map<string, string>();
  private readonly awaiting = new Set<string>();
  private readonly waiters = new Map<string, (() => void)[]>();

  constructor(private readonly timeoutMs: number) {}

  joining(room: string) {
    this.subjects.delete(room);
    this.awaiting.add(room);
  }

  forget(room: string) {
    this.subjects.delete(room);
    this.awaiting.delete(room);
    this.wake(room);
  }

  receive({ room, nick, subject }: RoomSubject, isBridgeNick: (nick: string) => boolean): boolean {
    const isJoinSubject = this.awaiting.delete(room);
    this.subjects.set(room, subject);
    this.wake(room);
    return !isJoinSubject && !!nick && !isBridgeNick(nick);
  }

  async current(room: string): Promise<string | undefined> {
    if (!this.subjects.has(room) && this.awaiting.has(room)) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, this.timeoutMs);
        timer.unref();
        this.waiters.set(room, [
          ...(this.waiters.get(room) ?? []),
          () => {
            clearTimeout(timer);
            resolve();
          },
        ]);
      });
    }
    return this.subjects.get(room);
  }

  private wake(room: string) {
    for (const wake of this.waiters.get(room) ?? []) {
      wake();
    }
    this.waiters.delete(room);
  }
}
