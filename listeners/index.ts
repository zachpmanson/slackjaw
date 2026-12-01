import type { App } from '@slack/bolt';
import type { Bridges } from '../bridge/bridges.js';
import type { XmppRooms } from '../bridge/xmpp-rooms.js';
import channels from './channels/index.js';
import messages from './messages/index.js';

const registerListeners = (app: App, bridges: Bridges, rooms: XmppRooms, botUserId: string) => {
  messages.register(app, bridges, rooms);
  channels.register(app, bridges, botUserId);
};

export default registerListeners;
