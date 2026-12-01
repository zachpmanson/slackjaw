import type { App } from '@slack/bolt';
import type { XmppRoom } from '../../bridge/xmpp-room.js';
import { relayToXmpp } from './relay-to-xmpp.js';

const register = (app: App, room: XmppRoom, channel: string) => {
  app.message(relayToXmpp(room, channel));
};

export default { register };
