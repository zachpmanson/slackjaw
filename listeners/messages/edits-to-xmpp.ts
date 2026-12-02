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

export type SlackChangeAction =
  | { kind: 'retract'; ts: string; author: SlackMessage }
  | { kind: 'correct'; message: SlackMessage; text: string };

const CHANGE_SUBTYPES = new Set(['message_changed', 'message_deleted']);

export const isSlackChange = (message: { subtype?: string }): boolean => CHANGE_SUBTYPES.has(message.subtype ?? '');

const isEdit = (current: ChangedMessage, previous: ChangedMessage | undefined): boolean =>
  current.edited?.ts !== previous?.edited?.ts || (!!current.bot_id && !current.edited);

export const readSlackChange = (change: SlackChange): SlackChangeAction | undefined => {
  const { channel, message: current, previous_message: previous } = change;
  if (change.subtype === 'message_deleted' || current?.subtype === 'tombstone') {
    const ts = change.subtype === 'message_deleted' ? (change.deleted_ts ?? previous?.ts) : current?.ts;
    if (!ts || !previous || previous.subtype === 'tombstone') {
      return undefined;
    }
    return { kind: 'retract', ts, author: { ...previous, channel } };
  }
  if (!current) {
    return undefined;
  }
  const message = { ...current, channel };
  const text = slackMessageText(message);
  if (!isEdit(current, previous) || !text || text === slackMessageText({ ...previous })) {
    return undefined;
  }
  return { kind: 'correct', message, text };
};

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

  const retract = async (room: string, ts: string, previous: SlackMessage) => {
    const relayed = bridgedFromSlack(room, previous.channel, ts);
    const author = relayed && authorOf(previous);
    if (!relayed || !author) {
      return;
    }
    await puppets.speak(room, await author, RETRACTION_FALLBACK, [], retractionOf(relayed.stanzaId));
  };

  const correct = async (room: string, edited: SlackMessage, text: string) => {
    const relayed = bridgedFromSlack(room, edited.channel, edited.ts);
    const author = relayed?.originId ? authorOf(edited) : undefined;
    if (!relayed?.originId || !author) {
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
    const action = room ? readSlackChange(change) : undefined;
    if (!room || !action) {
      return;
    }
    try {
      if (action.kind === 'retract') {
        await retract(room, action.ts, action.author);
      } else {
        await correct(room, action.message, action.text);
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
