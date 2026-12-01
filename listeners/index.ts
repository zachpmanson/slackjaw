import type { App } from '@slack/bolt';
import type { Bridges } from '../bridge/bridges.js';
import type { Topics } from '../bridge/topics.js';
import channels from './channels/index.js';
import messages from './messages/index.js';
import type { RelayContext } from './messages/relay-to-xmpp.js';
import reactions from './reactions/index.js';
import topics from './topics/index.js';

export type ListenerContext = RelayContext & { bridges: Bridges; topics?: Topics };

const registerListeners = (app: App, context: ListenerContext) => {
  messages.register(app, context);
  channels.register(app, context.bridges, context.puppets, context.own.userId, context.topics);
  if (context.topics) {
    topics.register(app, context.topics, context.own);
  }
  reactions.register(app, context.bridges, context.puppets, context.messageIds, context.own.userId);
};

export default registerListeners;
