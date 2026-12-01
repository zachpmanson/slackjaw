import type { App } from '@slack/bolt';
import { forgetChannelName, forgetSender, type RelayContext, relayToXmpp } from './relay-to-xmpp.js';

const register = (app: App, context: RelayContext) => {
  app.message(relayToXmpp(context));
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
