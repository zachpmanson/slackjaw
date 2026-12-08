import { xml } from '@xmpp/component';
import type { Element } from '@xmpp/xml';
import { threadOf } from './threads.js';

export const SLACK_METADATA = 'urn:slackjaw:slack:0';

export type SlackMetadata = { channel: string; ts: string; thread?: string; user?: string; bot?: string };

export type SlackMetadataSource = { channel: string; ts?: string; thread_ts?: string; user?: string; bot_id?: string };

const present = (attrs: Record<string, string | undefined>): Record<string, string> =>
  Object.fromEntries(Object.entries(attrs).filter((entry): entry is [string, string] => !!entry[1]));

export const slackMetadataElement = ({ channel, ts, thread, user, bot }: SlackMetadata): Element =>
  xml('slack', { xmlns: SLACK_METADATA, channel, ts, ...present({ thread, user, bot }) });

export const slackMetadataOf = (message: SlackMetadataSource): Element[] =>
  message.ts
    ? [
        slackMetadataElement({
          channel: message.channel,
          ts: message.ts,
          thread: threadOf(message),
          user: message.user,
          bot: message.bot_id,
        }),
      ]
    : [];

export const readSlackMetadata = (stanza: Element): SlackMetadata | undefined => {
  const attrs = stanza.getChild('slack', SLACK_METADATA)?.attrs;
  if (!attrs?.channel || !attrs.ts) {
    return undefined;
  }
  return {
    channel: String(attrs.channel),
    ts: String(attrs.ts),
    ...present({ thread: attrs.thread, user: attrs.user, bot: attrs.bot }),
  };
};

export const stripSlackMetadata = (stanza: Element): void => {
  stanza.children = stanza.children.filter((child) => typeof child === 'string' || !child.is('slack', SLACK_METADATA));
  for (const child of stanza.getChildElements()) {
    stripSlackMetadata(child);
  }
};
