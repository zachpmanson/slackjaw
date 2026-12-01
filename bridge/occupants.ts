import type { Element } from '@xmpp/xml';
import { VCARD_UPDATE } from './vcard-stanzas.js';

const MUC_USER = 'http://jabber.org/protocol/muc#user';
const NICK_CHANGED = '303';
const SHA1_HEX = /^[0-9a-f]{40}$/;

export type Occupant = {
  jid?: string;
  photoHash?: string;
};

export type OccupantPresence =
  | { kind: 'available'; room: string; nick: string; jid?: string; photoHash?: string }
  | { kind: 'left'; room: string; nick: string }
  | { kind: 'renamed'; room: string; nick: string; newNick: string };

export type AvatarLinks = {
  urlBase: string;
  domains: ReadonlySet<string>;
};

const bareJidOf = (jid: string): string => jid.split('/')[0].toLowerCase();

export const domainOf = (jid: string): string => {
  const bare = bareJidOf(jid);
  return bare.slice(bare.indexOf('@') + 1);
};

export const readOccupantPresence = (stanza: Element): OccupantPresence | null => {
  if (!stanza.is('presence') || stanza.attrs.type === 'error') {
    return null;
  }
  const from = String(stanza.attrs.from ?? '');
  const slash = from.indexOf('/');
  if (slash === -1 || slash === from.length - 1) {
    return null;
  }
  const room = from.slice(0, slash).toLowerCase();
  const nick = from.slice(slash + 1);
  const mucUser = stanza.getChild('x', MUC_USER);
  const item = mucUser?.getChild('item');
  if (stanza.attrs.type === 'unavailable') {
    const codes = (mucUser?.getChildren('status') ?? []).map((status) => status.attrs.code);
    const newNick = item?.attrs.nick;
    if (codes.includes(NICK_CHANGED) && newNick) {
      return { kind: 'renamed', room, nick, newNick: String(newNick) };
    }
    return { kind: 'left', room, nick };
  }
  if (stanza.attrs.type !== undefined) {
    return null;
  }
  const realJid = item?.attrs.jid;
  const photo = stanza.getChild('x', VCARD_UPDATE)?.getChild('photo');
  return {
    kind: 'available',
    room,
    nick,
    ...(realJid ? { jid: bareJidOf(String(realJid)) } : {}),
    ...(photo ? { photoHash: photo.text().trim().toLowerCase() } : {}),
  };
};

export class RoomOccupants {
  private readonly rooms = new Map<string, Map<string, Occupant>>();

  apply(presence: OccupantPresence) {
    const roomOccupants = this.roomOf(presence.room);
    const known = roomOccupants.get(presence.nick);
    if (presence.kind === 'left') {
      roomOccupants.delete(presence.nick);
      return;
    }
    if (presence.kind === 'renamed') {
      roomOccupants.delete(presence.nick);
      if (known) {
        roomOccupants.set(presence.newNick, known);
      }
      return;
    }
    roomOccupants.set(presence.nick, {
      jid: presence.jid ?? known?.jid,
      photoHash: presence.photoHash ?? known?.photoHash,
    });
  }

  at(room: string, nick: string): Occupant | undefined {
    return this.rooms.get(room.toLowerCase())?.get(nick);
  }

  addressesIn(room: string, excludedNicks: ReadonlySet<string>): string[] {
    const bareRoom = room.toLowerCase();
    const addresses = [...(this.rooms.get(bareRoom) ?? [])]
      .filter(([nick]) => !excludedNicks.has(nick))
      .map(([nick, { jid }]) => jid ?? `${bareRoom}/${nick}`);
    return [...new Set(addresses)];
  }

  addressesByNickIn(room: string, excludedNicks: ReadonlySet<string>): Map<string, string> {
    const bareRoom = room.toLowerCase();
    return new Map(
      [...(this.rooms.get(bareRoom) ?? [])]
        .filter(([nick]) => !excludedNicks.has(nick))
        .map(([nick, { jid }]) => [nick, jid ?? `${bareRoom}/${nick}`]),
    );
  }

  forget(room: string) {
    this.rooms.delete(room.toLowerCase());
  }

  clear() {
    this.rooms.clear();
  }

  private roomOf(room: string) {
    let roomOccupants = this.rooms.get(room);
    if (!roomOccupants) {
      roomOccupants = new Map();
      this.rooms.set(room, roomOccupants);
    }
    return roomOccupants;
  }
}

export const avatarUrl = (occupant: Occupant | undefined, links: AvatarLinks | undefined): string | undefined => {
  const jid = occupant?.jid;
  const hash = occupant?.photoHash;
  if (!links || !jid || !hash || !SHA1_HEX.test(hash) || !jid.includes('@')) {
    return undefined;
  }
  if (!links.domains.has(domainOf(jid))) {
    return undefined;
  }
  return `${links.urlBase}/${encodeURIComponent(jid)}?h=${hash}`;
};
