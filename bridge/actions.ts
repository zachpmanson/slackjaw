import type { XmppMention } from './mentions.js';

export const SLACK_ACTION_SUBTYPE = 'me_message';

const XMPP_ACTION_PREFIX = '/me ';
const PREFIX_LENGTH = Array.from(XMPP_ACTION_PREFIX).length;

export type ActionText = { body: string; mentions: XmppMention[] };

export const asXmppAction = ({ body, mentions }: ActionText): ActionText => ({
  body: `${XMPP_ACTION_PREFIX}${body}`,
  mentions: mentions.map(({ begin, end, jid }) => ({ begin: begin + PREFIX_LENGTH, end: end + PREFIX_LENGTH, jid })),
});

export const readXmppAction = ({ body, mentions }: ActionText): ActionText | undefined => {
  if (!body.startsWith(XMPP_ACTION_PREFIX) || !body.slice(XMPP_ACTION_PREFIX.length).trim()) {
    return undefined;
  }
  return {
    body: body.slice(XMPP_ACTION_PREFIX.length),
    mentions: mentions
      .filter(({ begin }) => begin >= PREFIX_LENGTH)
      .map(({ begin, end, jid }) => ({ begin: begin - PREFIX_LENGTH, end: end - PREFIX_LENGTH, jid })),
  };
};

export const slackAction = (mrkdwn: string): string =>
  mrkdwn
    .split('\n')
    .map((line) => {
      const text = line.trim();
      return text ? `_${text}_` : line;
    })
    .join('\n');
