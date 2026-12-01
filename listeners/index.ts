import type { App } from '@slack/bolt';
import type { Bridges } from '../bridge/bridges.js';
import type { Puppets } from '../bridge/puppets.js';
import channels from './channels/index.js';
import messages from './messages/index.js';

const registerListeners = (app: App, bridges: Bridges, puppets: Puppets, botUserId: string) => {
  messages.register(app, bridges, puppets);
  channels.register(app, bridges, botUserId);
};

export default registerListeners;
