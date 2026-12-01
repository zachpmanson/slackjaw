import type { App } from '@slack/bolt';
import type { Bridges } from '../../bridge/bridges.js';
import type { MessageIds } from '../../bridge/message-ids.js';
import type { Puppets } from '../../bridge/puppets.js';
import { forgetChannelName, forgetSender, relayToXmpp } from './relay-to-xmpp.js';

const register = (app: App, bridges: Bridges, puppets: Puppets, messageIds: MessageIds) => {
  app.message(relayToXmpp(bridges, puppets, messageIds));
  app.event('user_change', async ({ event }) => {
    forgetSender(event.user.id);
  });
  app.event('channel_rename', async ({ event }) => {
    forgetChannelName(event.channel.id);
  });
  app.event('group_rename', async ({ event }) => {
    forgetChannelName(event.channel.id);
  });
};

export default { register };
