import type { BridgeLogger } from './bridges.js';
import type { OccupantPresence } from './occupants.js';
import { escapeForSlack } from './relay.js';
import type { PresenceContext } from './xmpp-rooms.js';

export type JoinPartConfig = {
  delayMs: number;
};

export type JoinPartNotice = {
  channel: string;
  text: string;
};

export type JoinPartDeps = {
  channelFor: (room: string) => string | undefined;
  isBridgeOccupant: (room: string, nick: string) => boolean;
  post: (notice: JoinPartNotice) => Promise<void>;
  delayMs: number;
  logger: BridgeLogger;
};

type Attendance = { announced: boolean; present: boolean };

const listOf = (nicks: string[]): string =>
  nicks.length < 2 ? nicks.join('') : `${nicks.slice(0, -1).join(', ')} and ${nicks[nicks.length - 1]}`;

export const joinPartText = (joined: string[], left: string[]): string => {
  const parts = [
    ...(joined.length > 0 ? [`${listOf(joined)} joined`] : []),
    ...(left.length > 0 ? [`${listOf(left)} left`] : []),
  ];
  return escapeForSlack(`${parts.join(' and ')} the room`);
};

export class JoinPartNotices {
  private readonly rooms = new Map<string, Map<string, Attendance>>();
  private readonly timers = new Map<string, NodeJS.Timeout>();

  constructor(private readonly deps: JoinPartDeps) {}

  observe(presence: OccupantPresence, { live, fromBridge }: PresenceContext) {
    const attendance = this.attendanceIn(presence.room);
    if (presence.kind === 'renamed') {
      const known = attendance.get(presence.nick);
      attendance.delete(presence.nick);
      if (known && !fromBridge) {
        attendance.set(presence.newNick, known);
      }
      return;
    }
    if (fromBridge) {
      attendance.delete(presence.nick);
      return;
    }
    const known = attendance.get(presence.nick);
    if (presence.kind === 'available') {
      if (!live) {
        attendance.set(presence.nick, { announced: true, present: true });
      } else if (!known) {
        attendance.set(presence.nick, { announced: false, present: true });
        this.schedule(presence.room);
      } else if (!known.present) {
        known.present = true;
        this.schedule(presence.room);
      }
      return;
    }
    if (!known) {
      return;
    }
    if (!live) {
      attendance.delete(presence.nick);
      return;
    }
    known.present = false;
    this.schedule(presence.room);
  }

  reset() {
    for (const timer of this.timers.values()) {
      clearTimeout(timer);
    }
    this.timers.clear();
    this.rooms.clear();
  }

  async flush(room: string): Promise<void> {
    this.timers.delete(room);
    const attendance = this.rooms.get(room);
    if (!attendance) {
      return;
    }
    const joined: string[] = [];
    const left: string[] = [];
    for (const [nick, state] of attendance) {
      if (this.deps.isBridgeOccupant(room, nick)) {
        attendance.delete(nick);
        continue;
      }
      if (state.announced !== state.present) {
        (state.present ? joined : left).push(nick);
      }
      state.announced = state.present;
      if (!state.present) {
        attendance.delete(nick);
      }
    }
    const channel = this.deps.channelFor(room);
    if (!channel || (joined.length === 0 && left.length === 0)) {
      return;
    }
    await this.deps.post({ channel, text: joinPartText(joined, left) });
  }

  private schedule(room: string) {
    if (this.timers.has(room)) {
      return;
    }
    const timer = setTimeout(() => {
      this.flush(room).catch((error) => this.deps.logger.warn(`Unable to post who joined or left ${room}`, error));
    }, this.deps.delayMs);
    timer.unref();
    this.timers.set(room, timer);
  }

  private attendanceIn(room: string) {
    let attendance = this.rooms.get(room);
    if (!attendance) {
      attendance = new Map();
      this.rooms.set(room, attendance);
    }
    return attendance;
  }
}
