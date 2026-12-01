import type { Logger } from '@slack/bolt';
import { client, xml } from '@xmpp/client';
import type { BridgeConfig } from './config.js';
import { type RoomMessage, readRoomMessage } from './relay.js';

export type XmppRoom = {
  sendGroupchat: (body: string) => Promise<void>;
  stop: () => Promise<void>;
};

const joinPresence = (room: string, nick: string) =>
  xml(
    'presence',
    { to: `${room}/${nick}` },
    xml('x', { xmlns: 'http://jabber.org/protocol/muc' }, xml('history', { maxstanzas: '0' })),
  );

export const connectXmppRoom = async (
  config: BridgeConfig['xmpp'],
  onRoomMessage: (message: RoomMessage) => Promise<void>,
  logger: Logger,
): Promise<XmppRoom> => {
  const xmpp = client({
    service: config.service,
    domain: config.domain,
    username: config.username,
    password: config.password,
    resource: 'slack-bridge',
  });

  xmpp.on('error', (error) => logger.error('XMPP error', error));
  xmpp.on('online', async () => {
    await xmpp.send(joinPresence(config.room, config.nick));
    logger.info(`Joined XMPP room ${config.room} as ${config.nick}`);
  });
  xmpp.on('stanza', async (stanza) => {
    const message = readRoomMessage(stanza, config.room, config.nick);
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
    sendGroupchat: async (body: string) => {
      await xmpp.send(xml('message', { to: config.room, type: 'groupchat' }, xml('body', {}, body)));
    },
    stop: async () => {
      await xmpp.stop();
    },
  };
};
