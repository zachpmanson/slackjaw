import type { App } from '@slack/bolt';
import type { Bridges } from '../../bridge/bridges.js';
import type { Puppets } from '../../bridge/puppets.js';
import { forgetSender, relayToXmpp } from './relay-to-xmpp.js';

const register = (app: App, bridges: Bridges, puppets: Puppets) => {
  app.message(relayToXmpp(bridges, puppets));
  app.event('user_change', async ({ event }) => {
    forgetSender(event.user.id);
  });
};

export default { register };
