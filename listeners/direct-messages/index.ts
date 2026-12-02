import type { AllMiddlewareArgs, App, SlackEventMiddlewareArgs } from '@slack/bolt';
import { type DirectMessages, readAddressPrefix, slackHelpReply } from '../../bridge/direct-messages.js';
import { type MentionedUser, slackMentionIds, slackToXmpp, type XmppMention } from '../../bridge/mentions.js';
import { puppetLocalpart, puppetNick } from '../../bridge/puppets.js';
import {
  isOwnSlackMessage,
  type OwnSlackIdentity,
  type SlackMessage,
  shouldRelaySlackMessage,
} from '../../bridge/relay.js';
import type { DateSettings } from '../../bridge/slack-dates.js';
import type { SlackPeople } from '../../bridge/slack-people.js';
import type { XmppFormat } from '../../bridge/xmpp-format.js';
import { isSlackChange, readSlackChange, type SlackChange } from '../messages/edits-to-xmpp.js';
import { findChannelName, findSender, settled, withFileInfo } from '../messages/relay-to-xmpp.js';
import { relaySlackReactions } from '../reactions/relay-to-xmpp.js';

type DirectSlackMessage = SlackMessage & { channel_type?: string };

type MessageArgs = AllMiddlewareArgs & SlackEventMiddlewareArgs<'message'>;

export type DirectMessageContext = {
  directMessages: DirectMessages;
  people: SlackPeople;
  componentDomain: string;
  allowedDomains: ReadonlySet<string>;
  own: OwnSlackIdentity;
  dates?: DateSettings;
  xmppFormat?: XmppFormat;
};

export const directMessageText = async (
  client: AllMiddlewareArgs['client'],
  text: string,
  componentDomain: string,
  dates?: DateSettings,
  format?: XmppFormat,
): Promise<{ body: string; mentions: XmppMention[] }> => {
  const ids = slackMentionIds(text);
  const users = new Map<string, MentionedUser>();
  for (const userId of ids.users) {
    const mentioned = await settled(findSender(client, userId));
    if (mentioned) {
      users.set(userId, { nick: puppetNick(mentioned), jid: `${puppetLocalpart(mentioned)}@${componentDomain}` });
    }
  }
  const channels = new Map<string, string>();
  for (const channelId of ids.channels) {
    const name = await settled(findChannelName(client, channelId));
    if (name) {
      channels.set(channelId, name);
    }
  }
  return slackToXmpp(text, { users, channels, dates, format });
};

type ChangeContext = Pick<DirectMessageContext, 'directMessages' | 'componentDomain' | 'own' | 'dates' | 'xmppFormat'>;

const relayDirectChange = async (
  change: SlackChange,
  { directMessages, componentDomain, own, dates, xmppFormat }: ChangeContext,
  client: MessageArgs['client'],
) => {
  const action = readSlackChange(change);
  const author = action?.kind === 'retract' ? action.author : action?.message;
  if (!action || !author?.user || author.bot_id || isOwnSlackMessage(author, own)) {
    return;
  }
  const sender = await findSender(client, author.user);
  if (action.kind === 'retract') {
    await directMessages.retractFromSlack(sender, change.channel, action.ts);
    return;
  }
  const { text } = readAddressPrefix(action.message.text ?? action.text);
  const { body, mentions } = await directMessageText(client, text, componentDomain, dates, xmppFormat);
  if (body.trim()) {
    await directMessages.correctFromSlack(sender, action.message, body, mentions);
  }
};

export const relayDirectMessage =
  (context: Omit<DirectMessageContext, 'people'>) =>
  async ({ message, client, logger }: MessageArgs) => {
    const { directMessages, componentDomain, allowedDomains, own, dates, xmppFormat } = context;
    const slackMessage = message as DirectSlackMessage;
    if (slackMessage.channel_type !== 'im') {
      return;
    }
    try {
      if (isSlackChange(slackMessage)) {
        await relayDirectChange(slackMessage as unknown as SlackChange, context, client);
        return;
      }
      if (slackMessage.bot_id || !shouldRelaySlackMessage(slackMessage, own)) {
        return;
      }
      const { address, text } = readAddressPrefix(slackMessage.text ?? '');
      const sender = await findSender(client, slackMessage.user as string);
      const { body, mentions } = await directMessageText(client, text, componentDomain, dates, xmppFormat);
      const files = await Promise.all((slackMessage.files ?? []).map((file) => withFileInfo(client, file)));
      if (!body.trim() && files.length === 0) {
        return;
      }
      const outcome = await directMessages.fromSlack(sender, address, body, mentions, files, {
        channel: slackMessage.channel,
        ...(slackMessage.ts ? { ts: slackMessage.ts } : {}),
        ...(slackMessage.thread_ts ? { thread_ts: slackMessage.thread_ts } : {}),
      });
      if (outcome.kind !== 'sent') {
        await client.chat.postMessage({ channel: slackMessage.channel, text: slackHelpReply(outcome, allowedDomains) });
      }
    } catch (error) {
      logger.error(error);
    }
  };

const register = (app: App, { people, ...context }: DirectMessageContext) => {
  app.message(relayDirectMessage(context));
  const relayReactions = relaySlackReactions(
    (channel, ts) => context.directMessages.reactionTarget(channel, ts),
    context.own.userId,
  );
  app.event('reaction_added', relayReactions);
  app.event('reaction_removed', relayReactions);
  app.event('user_change', async () => {
    people.forget();
  });
};

export default { register };
