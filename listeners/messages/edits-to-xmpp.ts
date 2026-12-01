import type { AllMiddlewareArgs, SlackEventMiddlewareArgs } from '@slack/bolt';
import type { BridgeLogger } from '../../bridge/bridges.js';
import { correctionOf, RETRACTION_FALLBACK, retractionOf } from '../../bridge/edits.js';
import type { RelayedMessage } from '../../bridge/message-ids.js';
import { slackMessageText } from '../../bridge/message-text.js';
import type { SlackSender } from '../../bridge/puppets.js';
import { isOwnSlackMessage, type SlackMessage } from '../../bridge/relay.js';
import { ThreadRoots } from '../../bridge/threads.js';
import { findBotSender, findSender, type RelayContext, rememberRoot, xmppTextFor } from './relay-to-xmpp.js';

type SlackClient = AllMiddlewareArgs['client'];

type ChangedMessage = Omit<SlackMessage, 'channel'> & { edited?: { ts?: string } };

export type SlackChange = {
  channel: string;
  ts?: string;
  subtype?: string;
  message?: ChangedMessage;
  previous_message?: ChangedMessage;
  deleted_ts?: string;
};

const CHANGE_SUBTYPES = new Set(['message_changed', 'message_deleted']);

export const isSlackChange = (message: { subtype?: string }): boolean => CHANGE_SUBTYPES.has(message.subtype ?? '');

const isEdit = (current: ChangedMessage, previous: ChangedMessage | undefined): boolean =>
  current.edited?.ts !== previous?.edited?.ts || (!!current.bot_id && !current.edited);

export const relaySlackChange = (relayContext: RelayContext, client: SlackClient, logger: BridgeLogger) => {
  const { bridges, puppets, messageIds, own } = relayContext;
  const roots = relayContext.roots ?? new ThreadRoots();

  const authorOf = (message: SlackMessage): Promise<SlackSender> | undefined => {
    if (isOwnSlackMessage(message, own)) {
      return undefined;
    }
    if (message.bot_id) {
      return findBotSender(client, message);
    }
    return message.user ? findSender(client, message.user) : undefined;
  };

  const bridgedFromSlack = (room: string, channel: string, ts: string | undefined): RelayedMessage | undefined => {
    const relayed = ts ? messageIds.bySlack(channel, ts) : undefined;
    return relayed && relayed.room === room && !relayed.sender ? relayed : undefined;
  };

  const retract = async (room: string, channel: string, deletedTs: string | undefined, previous?: ChangedMessage) => {
    const relayed = bridgedFromSlack(room, channel, deletedTs);
    const alreadyGone = previous?.subtype === 'tombstone';
    const author = relayed && previous && !alreadyGone && authorOf({ ...previous, channel });
    if (!relayed || !author) {
      return;
    }
    await puppets.speak(room, await author, RETRACTION_FALLBACK, [], retractionOf(relayed.stanzaId));
  };

  const correct = async (room: string, channel: string, current: ChangedMessage, previous?: ChangedMessage) => {
    const relayed = bridgedFromSlack(room, channel, current.ts);
    const edited = { ...current, channel };
    const text = slackMessageText(edited);
    if (!relayed?.originId || !isEdit(current, previous) || !text || text === slackMessageText({ ...previous })) {
      return;
    }
    const author = authorOf(edited);
    if (!author) {
      return;
    }
    const sender = await author;
    const { plain, threaded } = await xmppTextFor(client, room, text, edited, relayContext, roots);
    await puppets.speak(room, sender, threaded.body, threaded.mentions, [
      ...threaded.extra,
      correctionOf(relayed.originId),
    ]);
    rememberRoot(roots, puppets, room, sender, edited, plain);
  };

  return async (change: SlackChange): Promise<void> => {
    const room = bridges.roomFor(change.channel);
    if (!room) {
      return;
    }
    try {
      if (change.subtype === 'message_deleted') {
        await retract(room, change.channel, change.deleted_ts ?? change.previous_message?.ts, change.previous_message);
      } else if (change.message?.subtype === 'tombstone') {
        await retract(room, change.channel, change.message.ts, change.previous_message);
      } else if (change.message) {
        await correct(room, change.channel, change.message, change.previous_message);
      }
    } catch (error) {
      logger.error(`Unable to relay a Slack ${change.subtype} from ${change.channel} to XMPP`, error);
    }
  };
};

export const relayChangesToXmpp = (relayContext: RelayContext) => {
  const order = relayContext.order ?? { slackLive: (_message: SlackMessage, relay: () => Promise<void>) => relay() };
  return async ({ message, client, logger }: AllMiddlewareArgs & SlackEventMiddlewareArgs<'message'>) => {
    const change = message as unknown as SlackChange;
    await order.slackLive(change as SlackMessage, () => relaySlackChange(relayContext, client, logger)(change));
  };
};
