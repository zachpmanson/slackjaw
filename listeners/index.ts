import type { App } from '@slack/bolt';
import type { XmppRoom } from '../bridge/xmpp-room.js';
import messages from './messages/index.js';

const registerListeners = (app: App, room: XmppRoom, channel: string) => {
  messages.register(app, room, channel);
};

export default registerListeners;
