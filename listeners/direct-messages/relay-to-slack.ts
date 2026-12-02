import type { BridgeLogger } from '../../bridge/bridges.js';
import { eitherXmppId, readConversation } from '../../bridge/direct-conversations.js';
import type { DirectToSlack } from '../../bridge/direct-messages.js';
import type { MessageIds, RelayedMessage } from '../../bridge/message-ids.js';
import { ReactionTally } from '../../bridge/reactions.js';
import { type RelayToSlackDeps, relayToSlack } from '../../bridge/relay-to-slack.js';
import { type RetractionsToSlack, relayRetractionsToSlack } from '../../bridge/retractions-to-slack.js';
import type { SlackPeople } from '../../bridge/slack-people.js';
import { type ReactionsToSlack, relayReactionsToSlack } from '../reactions/relay-to-slack.js';

export type DirectToSlackDeps = Pick<
  RelayToSlackDeps,
  'rootInSlack' | 'postMessage' | 'updateMessage' | 'deleteMessage' | 'files' | 'xmppFormat' | 'messageLength'
> &
  Pick<RetractionsToSlack, 'deleteFile'> & {
    client: ReactionsToSlack['client'];
    people: Pick<SlackPeople, 'byJid'>;
    messageIds: Pick<MessageIds, 'record' | 'bySlack' | 'byStanzaId' | 'byOriginId'>;
    logger: BridgeLogger;
  };

export const directRelaysToSlack = (deps: DirectToSlackDeps): DirectToSlack => {
  const messageIds = {
    record: (message: RelayedMessage) => deps.messageIds.record(message),
    bySlack: (channel: string, ts: string) => deps.messageIds.bySlack(channel, ts),
    ...eitherXmppId(deps.messageIds),
  };
  const bridges = { channelFor: (conversation: string) => readConversation(conversation)?.channel };
  const senderOf = (_conversation: string, partner: string) => partner;
  return {
    relay: relayToSlack({
      bridges,
      puppets: { slackUsersIn: () => ({ byNick: new Map(), byJid: deps.people.byJid() }) },
      rooms: { occupantAt: () => undefined },
      messageIds,
      rootInSlack: deps.rootInSlack,
      postMessage: deps.postMessage,
      updateMessage: deps.updateMessage,
      deleteMessage: deps.deleteMessage,
      files: deps.files,
      broadcastsIn: () => false,
      userGroupHandles: async () => new Map(),
      ...(deps.xmppFormat ? { xmppFormat: deps.xmppFormat } : {}),
      ...(deps.messageLength ? { messageLength: deps.messageLength } : {}),
      logger: deps.logger,
    }),
    retract: relayRetractionsToSlack({
      bridges,
      messageIds,
      senderOf,
      deleteMessage: deps.deleteMessage,
      ...(deps.deleteFile ? { deleteFile: deps.deleteFile } : {}),
      logger: deps.logger,
    }),
    react: relayReactionsToSlack({
      client: deps.client,
      bridges,
      messageIds,
      tally: new ReactionTally(),
      senderOf,
      logger: deps.logger,
    }),
  };
};
