import type { App } from '@slack/bolt';
import type { Bridges } from '../../bridge/bridges.js';
import type { MessageIds } from '../../bridge/message-ids.js';
import type { Puppets } from '../../bridge/puppets.js';
import { relayReactionToXmpp } from './relay-to-xmpp.js';

const register = (
  app: App,
  bridges: Bridges,
  puppets: Puppets,
  messageIds: Pick<MessageIds, 'bySlack'>,
  botUserId: string,
) => {
  const relay = relayReactionToXmpp(bridges, puppets, messageIds, botUserId);
  app.event('reaction_added', relay);
  app.event('reaction_removed', relay);
};

export default { register };
