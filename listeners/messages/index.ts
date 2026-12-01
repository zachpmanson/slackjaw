import type { App } from '@slack/bolt';
import type { Bridges } from '../../bridge/bridges.js';
import type { XmppRooms } from '../../bridge/xmpp-rooms.js';
import { relayToXmpp } from './relay-to-xmpp.js';

const register = (app: App, bridges: Bridges, rooms: XmppRooms) => {
  app.message(relayToXmpp(bridges, rooms));
};

export default { register };
