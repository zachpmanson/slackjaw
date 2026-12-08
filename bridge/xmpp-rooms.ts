import { randomUUID } from 'node:crypto';
import type { Logger } from '@slack/bolt';
import { component } from '@xmpp/component';
import type { Element } from '@xmpp/xml';
import type { XmppConfig } from './config.js';
import { type RoomRetraction, readRoomRetraction } from './edits.js';
import { fileMessage } from './file-stanzas.js';
import {
  type ArchiveFin,
  type ArchiveRequest,
  archiveQuery,
  readArchivedStanza,
  readArchiveFin,
} from './mam-stanzas.js';
import type { XmppMention } from './mentions.js';
import {
  type Affiliation,
  affiliationChange,
  affiliationListRequest,
  bareJid,
  changedConfigFields,
  configFormRequest,
  configFormSubmit,
  directInvite,
  findConfigForm,
  groupchatMessage,
  type JoinResult,
  joinPresence,
  leavePresence,
  mediatedInvite,
  missingConfigFields,
  ROOM_AFFILIATIONS,
  type RoomAffiliation,
  readAffiliationList,
  readJoinPresence,
} from './muc-stanzas.js';
import { domainOf, type Occupant, type OccupantPresence, RoomOccupants, readOccupantPresence } from './occupants.js';
import { isReactionsMessage, type RoomReactions, reactionsMessage, readRoomReactions } from './reactions.js';
import { type RoomMessage, readRoomMessage } from './relay.js';
import { stripSlackMetadata } from './slack-metadata.js';
import { readReflection, readStanzaId } from './stanza-ids.js';
import { type RoomSubject, RoomSubjects, readRoomSubject, subjectMessage } from './subjects.js';
import { decodeUtf8AcrossReads, type SocketReader } from './utf8-reads.js';
import { VCARD, type VcardProfile, vcard } from './vcard-stanzas.js';

export type JoinOutcome = 'joined' | 'created' | 'refused';

export type ArchivedRoomMessage = {
  stanzaId: string;
  sentAt: Date;
  message?: RoomMessage;
};

export type ArchivePage = ArchiveFin & { messages: ArchivedRoomMessage[] };

export type PresenceContext = {
  live: boolean;
  fromBridge: boolean;
};

export type XmppRooms = {
  join: (room: string) => Promise<JoinOutcome>;
  joinAs: (room: string, jid: string, nick: string, photoHash?: string) => Promise<JoinOutcome>;
  isPresent: (room: string, jid: string) => boolean;
  isOpenPublicRoom: (room: string) => Promise<boolean>;
  occupantsIn: (room: string) => ReadonlyMap<string, string>;
  occupantAt: (room: string, nick: string) => Occupant | undefined;
  peopleIn: (room: string) => string[];
  peopleByNickIn: (room: string) => ReadonlyMap<string, string>;
  configure: (room: string, values: Record<string, string>) => Promise<boolean>;
  grant: (room: string, jid: string, affiliation: Affiliation) => Promise<void>;
  grantOwner: (room: string, jid: string) => Promise<void>;
  invite: (room: string, jid: string, reason: string) => Promise<void>;
  inviteThroughRoom: (room: string, jid: string, reason: string) => Promise<void>;
  affiliationsIn: (room: string) => Promise<Map<string, RoomAffiliation>>;
  leave: (room: string) => Promise<void>;
  leaveAs: (room: string, jid: string) => Promise<void>;
  send: (
    room: string,
    from: string,
    body: string,
    mentions?: XmppMention[],
    extra?: Element[],
    id?: string,
  ) => Promise<string | undefined>;
  sendFile: (room: string, from: string, url: string, extra?: Element[], desc?: string) => Promise<string | undefined>;
  request: (iq: Element) => Promise<Element>;
  react: (room: string, from: string, messageId: string, reactions: string[], extra?: Element[]) => Promise<void>;
  onReactions: (handler: (reactions: RoomReactions) => Promise<void>) => void;
  onRetractions: (handler: (retraction: RoomRetraction) => Promise<void>) => void;
  queryArchive: (room: string, request: ArchiveRequest) => Promise<ArchivePage>;
  onReconnect: (listener: (rejoined: Promise<void>) => void) => void;
  answerVcards: (profileOf: (jid: string) => Promise<VcardProfile | undefined>) => void;
  answerDirectMessages: (handler: (stanza: Element) => Promise<void>) => void;
  sendStanza: (stanza: Element) => Promise<void>;
  setSubject: (room: string, subject: string) => Promise<void>;
  subjectOf: (room: string) => Promise<string | undefined>;
  onSubjectChange: (handler: (change: Required<RoomSubject>) => Promise<void>) => void;
  isBridgeNick: (room: string, nick: string) => boolean;
  onPresence: (handler: (presence: OccupantPresence, context: PresenceContext) => void) => void;
  stop: () => Promise<void>;
};

const JOIN_TIMEOUT_MS = 15_000;
const REFLECTION_TIMEOUT_MS = 15_000;
const NICK_ATTEMPTS = 3;
const SUBJECT_TIMEOUT_MS = 5_000;

export const connectXmppRooms = async (
  config: XmppConfig,
  onRoomMessage: (message: RoomMessage) => Promise<void>,
  logger: Logger,
  onUnrelayed: (room: string, stanzaId: string) => void = () => {},
): Promise<XmppRooms> => {
  const xmpp = component({ service: config.service, domain: config.domain, password: config.password });
  decodeUtf8AcrossReads(xmpp as unknown as SocketReader);
  const bridgeJid = `${config.domain}/slackjaw`;
  const occupants = new Map<string, Map<string, string>>();
  const pendingJoins = new Map<string, (result: JoinResult) => void>();
  const pendingReflections = new Map<string, { room: string; from: string; settle: (stanzaId?: string) => void }>();
  const photoHashes = new Map<string, string>();
  const occupantDetails = new RoomOccupants();
  let onRoomReactions: ((reactions: RoomReactions) => Promise<void>) | undefined;
  let onRoomRetraction: ((retraction: RoomRetraction) => Promise<void>) | undefined;
  const archiveQueries = new Map<string, { room: string; messages: ArchivedRoomMessage[] }>();
  const reconnectListeners: ((rejoined: Promise<void>) => void)[] = [];
  let wasOnline = false;
  let onDirectMessage: ((stanza: Element) => Promise<void>) | undefined;
  const subjects = new RoomSubjects(SUBJECT_TIMEOUT_MS);
  const componentNicks = new Map<string, Set<string>>();
  let onRoomSubjectChange: ((change: Required<RoomSubject>) => Promise<void>) | undefined;
  let onOccupantPresence: ((presence: OccupantPresence, context: PresenceContext) => void) | undefined;

  const componentNicksIn = (room: string) => {
    let nicks = componentNicks.get(room);
    if (!nicks) {
      nicks = new Set();
      componentNicks.set(room, nicks);
    }
    return nicks;
  };

  const occupantsOf = (room: string) => {
    let roomOccupants = occupants.get(room);
    if (!roomOccupants) {
      roomOccupants = new Map();
      occupants.set(room, roomOccupants);
    }
    return roomOccupants;
  };

  const ownNicks = () =>
    new Map([...occupants].map(([room, roomOccupants]) => [room, new Set(roomOccupants.values())]));

  const requestJoin = (room: string, jid: string, nick: string, photoHash?: string) =>
    new Promise<JoinResult>((resolve, reject) => {
      const key = `${room} ${jid}`;
      componentNicksIn(room).add(nick);
      if (jid === bridgeJid) {
        subjects.joining(room);
      }
      const timer = setTimeout(() => {
        pendingJoins.delete(key);
        reject(new Error(`Timed out joining XMPP room ${room} as ${jid}`));
      }, JOIN_TIMEOUT_MS);
      pendingJoins.set(key, (result) => {
        clearTimeout(timer);
        pendingJoins.delete(key);
        resolve(result);
      });
      xmpp.send(joinPresence(jid, room, nick, photoHash)).catch((error) => {
        clearTimeout(timer);
        pendingJoins.delete(key);
        reject(error);
      });
    });

  const joinAs = async (room: string, jid: string, wantedNick: string, photoHash?: string): Promise<JoinOutcome> => {
    if (photoHash) {
      photoHashes.set(jid, photoHash);
    }
    let nick = wantedNick;
    for (let attempt = 0; attempt < NICK_ATTEMPTS; attempt++) {
      const result = await requestJoin(room, jid, nick, photoHashes.get(jid));
      if ((result.kind === 'conflict' || result.kind === 'refused') && !ownNicks().get(room)?.has(nick)) {
        componentNicks.get(room)?.delete(nick);
      }
      if (result.kind === 'conflict') {
        nick = `${nick}_`;
        continue;
      }
      if (result.kind === 'refused') {
        if (jid === bridgeJid) {
          subjects.forget(room);
        }
        logger.warn(`XMPP room ${room} refused ${jid}: ${result.condition}`);
        return 'refused';
      }
      occupantsOf(room).set(jid, result.nick);
      logger.info(`Joined XMPP room ${room} as ${result.nick} (${jid})`);
      return result.kind;
    }
    logger.warn(`XMPP room ${room} has no free nick for ${jid}`);
    return 'refused';
  };

  xmpp.on('error', (error) => logger.error('XMPP error', error));
  xmpp.on('online', () => {
    if (!wasOnline) {
      wasOnline = true;
      return;
    }
    const previous = [...occupants].flatMap(([room, roomOccupants]) =>
      [...roomOccupants].map(([jid, nick]) => ({ room, jid, nick })),
    );
    occupants.clear();
    occupantDetails.clear();
    const rejoined = Promise.all(
      previous.map(({ room, jid, nick }) =>
        joinAs(room, jid, nick).then(
          () => undefined,
          (error) => logger.error(`Unable to rejoin XMPP room ${room} as ${jid}`, error),
        ),
      ),
    ).then(() => undefined);
    for (const listener of reconnectListeners) {
      listener(rejoined);
    }
  });
  xmpp.on('stanza', async (stanza) => {
    stripSlackMetadata(stanza);
    const to = String(stanza.attrs.to ?? '');
    if (stanza.is('presence')) {
      const settle = pendingJoins.get(`${bareJid(String(stanza.attrs.from ?? ''))} ${to}`);
      const result = settle && readJoinPresence(stanza);
      if (settle && result) {
        settle(result);
      }
      const presence = to === bridgeJid ? readOccupantPresence(stanza) : null;
      const isPuppet = presence?.kind === 'available' && !!presence.jid && domainOf(presence.jid) === config.domain;
      if (presence && !isPuppet) {
        occupantDetails.apply(presence);
      }
      if (presence && onOccupantPresence) {
        onOccupantPresence(presence, {
          live: occupants.get(presence.room)?.has(bridgeJid) ?? false,
          fromBridge: isPuppet || (componentNicks.get(presence.room)?.has(presence.nick) ?? false),
        });
      }
      return;
    }
    const reflection = readReflection(stanza);
    const pending = reflection && pendingReflections.get(reflection.messageId);
    if (reflection && pending && pending.room === reflection.room && pending.from === reflection.to) {
      if (reflection.error) {
        logger.warn(`XMPP room ${reflection.room} refused a message from ${reflection.to}: ${reflection.error}`);
      }
      pending.settle(reflection.stanzaId);
    }
    if (to !== bridgeJid) {
      if (onDirectMessage && stanza.is('message')) {
        await onDirectMessage(stanza).catch((error) => logger.error('Unable to relay XMPP direct message', error));
      }
      return;
    }
    const retraction = readRoomRetraction(stanza, ownNicks());
    if (retraction) {
      const stanzaId = readStanzaId(stanza, retraction.room);
      if (stanzaId) {
        onUnrelayed(retraction.room, stanzaId);
      }
      await onRoomRetraction?.(retraction).catch((error) =>
        logger.error('Unable to relay an XMPP retraction to Slack', error),
      );
      return;
    }
    if (isReactionsMessage(stanza)) {
      const room = bareJid(String(stanza.attrs.from ?? ''));
      const stanzaId = readStanzaId(stanza, room);
      if (stanzaId) {
        onUnrelayed(room, stanzaId);
      }
      const reactions = readRoomReactions(stanza, ownNicks());
      try {
        if (reactions && onRoomReactions) {
          await onRoomReactions(reactions);
        }
      } catch (error) {
        logger.error('Unable to relay XMPP reactions to Slack', error);
      }
      return;
    }
    const subject = readRoomSubject(stanza);
    if (subject) {
      const stanzaId = readStanzaId(stanza, subject.room);
      if (stanzaId) {
        onUnrelayed(subject.room, stanzaId);
      }
      const isChange = subjects.receive(subject, (nick) => !!ownNicks().get(subject.room)?.has(nick));
      if (isChange && onRoomSubjectChange) {
        await onRoomSubjectChange({ room: subject.room, nick: subject.nick as string, subject: subject.subject }).catch(
          (error) => logger.error(`Unable to relay the subject of ${subject.room} to Slack`, error),
        );
      }
      return;
    }
    const archived = readArchivedStanza(stanza);
    const query = archived && archiveQueries.get(archived.queryId);
    if (archived && query && bareJid(String(stanza.attrs.from ?? '')) === query.room) {
      const fromBridge = !!archived.realJid && domainOf(archived.realJid) === config.domain;
      const message =
        fromBridge || isReactionsMessage(archived.message) ? null : readRoomMessage(archived.message, ownNicks());
      query.messages.push({
        stanzaId: archived.stanzaId,
        sentAt: archived.sentAt,
        ...(message ? { message: { ...message, stanzaId: archived.stanzaId } } : {}),
      });
      return;
    }
    const message = readRoomMessage(stanza, ownNicks());
    if (!message) {
      const room =
        stanza.is('message') && stanza.attrs.type === 'groupchat' && bareJid(String(stanza.attrs.from ?? ''));
      const stanzaId = room && readStanzaId(stanza, room);
      if (room && stanzaId) {
        onUnrelayed(room, stanzaId);
      }
      return;
    }
    try {
      await onRoomMessage(message);
    } catch (error) {
      logger.error('Unable to relay XMPP message to Slack', error);
    }
  });

  await xmpp.start();

  const sendTracked = (room: string, from: string, stanza: (id: string) => Element, id: string = randomUUID()) =>
    new Promise<string | undefined>((resolve, reject) => {
      const timer = setTimeout(() => {
        pendingReflections.delete(id);
        logger.warn(`XMPP room ${room} did not reflect a message from ${from}`);
        resolve(undefined);
      }, REFLECTION_TIMEOUT_MS);
      pendingReflections.set(id, {
        room,
        from,
        settle: (stanzaId) => {
          clearTimeout(timer);
          pendingReflections.delete(id);
          resolve(stanzaId);
        },
      });
      xmpp.send(stanza(id)).catch((error) => {
        clearTimeout(timer);
        pendingReflections.delete(id);
        reject(error);
      });
    });

  const grant = async (room: string, jid: string, affiliation: Affiliation) => {
    await xmpp.iqCaller.request(affiliationChange(bridgeJid, room, jid, affiliation));
  };

  return {
    join: (room) => joinAs(room, bridgeJid, config.nick),
    joinAs,
    isPresent: (room, jid) => occupants.get(room)?.has(jid) ?? false,
    isOpenPublicRoom: async (room) => {
      if (!occupants.get(room)?.has(bridgeJid)) return false;
      const expected = {
        'muc#roomconfig_publicroom': '1',
        'muc#roomconfig_membersonly': '0',
        'muc#roomconfig_passwordprotectedroom': '0',
      };
      const form = findConfigForm(await xmpp.iqCaller.request(configFormRequest(bridgeJid, room)));
      return (
        !!form && missingConfigFields(form, expected).length === 0 && changedConfigFields(form, expected).length === 0
      );
    },
    occupantsIn: (room) => new Map(occupants.get(room) ?? []),
    occupantAt: (room, nick) => occupantDetails.at(room, nick),
    peopleIn: (room) => occupantDetails.addressesIn(room, new Set(occupants.get(room)?.values())),
    peopleByNickIn: (room) => occupantDetails.addressesByNickIn(room, new Set(occupants.get(room)?.values())),
    configure: async (room, values) => {
      const form = findConfigForm(await xmpp.iqCaller.request(configFormRequest(bridgeJid, room)));
      if (!form) {
        throw new Error(`XMPP room ${room} sent no configuration form`);
      }
      const missing = missingConfigFields(form, values);
      if (missing.length > 0) {
        logger.warn(`XMPP room ${room} has no configuration fields ${missing.join(', ')}`);
      }
      if (changedConfigFields(form, values).length === 0) {
        return false;
      }
      await xmpp.iqCaller.request(configFormSubmit(bridgeJid, room, form, values));
      return true;
    },
    grant,
    grantOwner: (room, jid) => grant(room, jid, 'owner'),
    invite: async (room, jid, reason) => {
      await xmpp.send(directInvite(bridgeJid, room, jid, reason));
    },
    inviteThroughRoom: async (room, jid, reason) => {
      await xmpp.send(mediatedInvite(bridgeJid, room, jid, reason));
    },
    affiliationsIn: async (room) => {
      const affiliations = new Map<string, RoomAffiliation>();
      for (const affiliation of ROOM_AFFILIATIONS) {
        const response = await xmpp.iqCaller.request(affiliationListRequest(bridgeJid, room, affiliation));
        for (const jid of readAffiliationList(response)) {
          affiliations.set(jid, affiliation);
        }
      }
      return affiliations;
    },
    leave: async (room) => {
      const roomOccupants = occupants.get(room) ?? new Map([[bridgeJid, config.nick]]);
      occupants.delete(room);
      occupantDetails.forget(room);
      subjects.forget(room);
      for (const [jid, nick] of roomOccupants) {
        await xmpp.send(leavePresence(jid, room, nick));
      }
    },
    leaveAs: async (room, jid) => {
      const nick = occupants.get(room)?.get(jid);
      if (nick === undefined) {
        return;
      }
      occupants.get(room)?.delete(jid);
      await xmpp.send(leavePresence(jid, room, nick));
    },
    send: (room, from, body, mentions = [], extra = [], id = randomUUID()) =>
      sendTracked(room, from, (tracked) => groupchatMessage(from, room, body, mentions, tracked, extra), id),
    sendFile: (room, from, url, extra, desc) =>
      sendTracked(room, from, (id) => fileMessage(from, room, url, id, extra ?? [], desc)),
    request: (iq) => xmpp.iqCaller.request(iq),
    react: async (room, from, messageId, reactions, extra) => {
      await xmpp.send(reactionsMessage(from, room, messageId, reactions, randomUUID(), 'groupchat', extra));
    },
    onRetractions: (handler) => {
      onRoomRetraction = handler;
    },
    onReactions: (handler) => {
      onRoomReactions = handler;
    },
    queryArchive: async (room, request) => {
      const queryId = randomUUID();
      const messages: ArchivedRoomMessage[] = [];
      archiveQueries.set(queryId, { room, messages });
      try {
        const fin = readArchiveFin(await xmpp.iqCaller.request(archiveQuery(bridgeJid, room, queryId, request)));
        return { ...fin, messages };
      } finally {
        archiveQueries.delete(queryId);
      }
    },
    onReconnect: (listener) => {
      reconnectListeners.push(listener);
    },
    answerVcards: (profileOf) => {
      xmpp.iqCallee.get(VCARD, 'vCard', async (context) => {
        const to = String(context.stanza.attrs.to ?? '');
        try {
          return vcard(await profileOf(to));
        } catch (error) {
          logger.warn(`Unable to build the vCard of ${to}`, error);
          return vcard();
        }
      });
    },
    answerDirectMessages: (handler) => {
      onDirectMessage = handler;
    },
    sendStanza: async (stanza) => {
      await xmpp.send(stanza);
    },
    setSubject: async (room, subject) => {
      await xmpp.send(subjectMessage(bridgeJid, room, subject));
    },
    subjectOf: (room) => subjects.current(room),
    onSubjectChange: (handler) => {
      onRoomSubjectChange = handler;
    },
    isBridgeNick: (room, nick) => componentNicks.get(room.toLowerCase())?.has(nick) ?? false,
    onPresence: (handler) => {
      onOccupantPresence = handler;
    },
    stop: async () => {
      await xmpp.stop();
    },
  };
};
