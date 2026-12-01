import type { Logger } from '@slack/bolt';
import { client } from '@xmpp/client';
import type { XmppConfig } from './config.js';
import {
  bareJid,
  configFormRequest,
  configFormSubmit,
  directInvite,
  findConfigForm,
  groupchatMessage,
  type JoinResult,
  joinPresence,
  leavePresence,
  missingConfigFields,
  ownerAffiliation,
  readJoinPresence,
} from './muc-stanzas.js';
import { type RoomMessage, readRoomMessage } from './relay.js';

export type JoinOutcome = 'joined' | 'created' | 'refused';

export type XmppRooms = {
  join: (room: string) => Promise<JoinOutcome>;
  configure: (room: string, values: Record<string, string>) => Promise<void>;
  grantOwner: (room: string, jid: string) => Promise<void>;
  invite: (room: string, jid: string, reason: string) => Promise<void>;
  leave: (room: string) => Promise<void>;
  send: (room: string, body: string) => Promise<void>;
  stop: () => Promise<void>;
};

const JOIN_TIMEOUT_MS = 15_000;
const NICK_ATTEMPTS = 3;

export const connectXmppRooms = async (
  config: XmppConfig,
  onRoomMessage: (message: RoomMessage) => Promise<void>,
  logger: Logger,
): Promise<XmppRooms> => {
  const xmpp = client({
    service: config.service,
    domain: config.domain,
    username: config.username,
    password: config.password,
    resource: 'slack-bridge',
  });
  const ownNicks = new Map<string, string>();
  const pendingJoins = new Map<string, (result: JoinResult) => void>();
  let wasOnline = false;

  const requestJoin = (room: string, nick: string) =>
    new Promise<JoinResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        pendingJoins.delete(room);
        reject(new Error(`Timed out joining XMPP room ${room}`));
      }, JOIN_TIMEOUT_MS);
      pendingJoins.set(room, (result) => {
        clearTimeout(timer);
        pendingJoins.delete(room);
        resolve(result);
      });
      xmpp.send(joinPresence(room, nick)).catch((error) => {
        clearTimeout(timer);
        pendingJoins.delete(room);
        reject(error);
      });
    });

  const join = async (room: string): Promise<JoinOutcome> => {
    let nick = config.nick;
    for (let attempt = 0; attempt < NICK_ATTEMPTS; attempt++) {
      const result = await requestJoin(room, nick);
      if (result.kind === 'conflict') {
        nick = `${nick}_`;
        continue;
      }
      if (result.kind === 'refused') {
        logger.warn(`XMPP room ${room} refused the bridge: ${result.condition}`);
        return 'refused';
      }
      ownNicks.set(room, result.nick);
      logger.info(`Joined XMPP room ${room} as ${result.nick}`);
      return result.kind;
    }
    logger.warn(`XMPP room ${room} has no free nick for the bridge`);
    return 'refused';
  };

  xmpp.on('error', (error) => logger.error('XMPP error', error));
  xmpp.on('online', () => {
    if (!wasOnline) {
      wasOnline = true;
      return;
    }
    const rooms = [...ownNicks.keys()];
    ownNicks.clear();
    for (const room of rooms) {
      join(room).catch((error) => logger.error(`Unable to rejoin XMPP room ${room}`, error));
    }
  });
  xmpp.on('stanza', async (stanza) => {
    if (stanza.is('presence')) {
      const settle = pendingJoins.get(bareJid(String(stanza.attrs.from ?? '')));
      const result = settle && readJoinPresence(stanza);
      if (settle && result) {
        settle(result);
      }
      return;
    }
    const message = readRoomMessage(stanza, ownNicks);
    if (!message) {
      return;
    }
    try {
      await onRoomMessage(message);
    } catch (error) {
      logger.error('Unable to relay XMPP message to Slack', error);
    }
  });

  await xmpp.start();

  return {
    join,
    configure: async (room, values) => {
      const form = findConfigForm(await xmpp.iqCaller.request(configFormRequest(room)));
      if (!form) {
        throw new Error(`XMPP room ${room} sent no configuration form`);
      }
      const missing = missingConfigFields(form, values);
      if (missing.length > 0) {
        logger.warn(`XMPP room ${room} has no configuration fields ${missing.join(', ')}`);
      }
      await xmpp.iqCaller.request(configFormSubmit(room, form, values));
    },
    grantOwner: async (room, jid) => {
      await xmpp.iqCaller.request(ownerAffiliation(room, jid));
    },
    invite: async (room, jid, reason) => {
      await xmpp.send(directInvite(room, jid, reason));
    },
    leave: async (room) => {
      const nick = ownNicks.get(room) ?? config.nick;
      ownNicks.delete(room);
      await xmpp.send(leavePresence(room, nick));
    },
    send: async (room, body) => {
      await xmpp.send(groupchatMessage(room, body));
    },
    stop: async () => {
      await xmpp.stop();
    },
  };
};
