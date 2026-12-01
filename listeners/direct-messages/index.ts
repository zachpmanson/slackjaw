import type { AllMiddlewareArgs, App, SlackEventMiddlewareArgs } from '@slack/bolt';
import { type DirectMessages, readAddressPrefix, slackHelpReply } from '../../bridge/direct-messages.js';
import { type MentionedUser, slackMentionIds, slackToXmpp, type XmppMention } from '../../bridge/mentions.js';
import { puppetLocalpart, puppetNick } from '../../bridge/puppets.js';
import { type OwnSlackIdentity, type SlackMessage, shouldRelaySlackMessage } from '../../bridge/relay.js';
import type { DateSettings } from '../../bridge/slack-dates.js';
import type { SlackPeople } from '../../bridge/slack-people.js';
import type { XmppFormat } from '../../bridge/xmpp-format.js';
import { findChannelName, findSender, settled, withFileInfo } from '../messages/relay-to-xmpp.js';

type DirectSlackMessage = SlackMessage & { channel_type?: string };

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

export const relayDirectMessage =
  ({ directMessages, componentDomain, allowedDomains, own, dates, xmppFormat }: Omit<DirectMessageContext, 'people'>) =>
  async ({ message, client, logger }: AllMiddlewareArgs & SlackEventMiddlewareArgs<'message'>) => {
    const slackMessage = message as DirectSlackMessage;
    if (slackMessage.channel_type !== 'im' || slackMessage.bot_id || !shouldRelaySlackMessage(slackMessage, own)) {
      return;
    }
    try {
      const { address, text } = readAddressPrefix(slackMessage.text ?? '');
      const sender = await findSender(client, slackMessage.user as string);
      const { body, mentions } = await directMessageText(client, text, componentDomain, dates, xmppFormat);
      const files = await Promise.all((slackMessage.files ?? []).map((file) => withFileInfo(client, file)));
      if (!body.trim() && files.length === 0) {
        return;
      }
      const outcome = await directMessages.fromSlack(sender, address, body, mentions, files);
      if (outcome.kind !== 'sent') {
        await client.chat.postMessage({ channel: slackMessage.channel, text: slackHelpReply(outcome, allowedDomains) });
      }
    } catch (error) {
      logger.error(error);
    }
  };

const register = (app: App, { people, ...context }: DirectMessageContext) => {
  app.message(relayDirectMessage(context));
  app.event('user_change', async () => {
    people.forget();
  });
};

export default { register };
