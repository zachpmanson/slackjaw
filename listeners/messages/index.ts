import type { App } from '@slack/bolt';
import { isSlackChange, relayChangesToXmpp } from './edits-to-xmpp.js';
import { forgetChannelName, forgetSender, type RelayContext, relayToXmpp } from './relay-to-xmpp.js';

const register = (app: App, context: RelayContext) => {
  const relayMessage = relayToXmpp(context);
  const relayChange = relayChangesToXmpp(context);
  app.message(async (args) => (isSlackChange(args.message) ? relayChange(args) : relayMessage(args)));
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
