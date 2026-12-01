import type { Element } from '@xmpp/xml';
import type { BridgeLogger } from './bridges.js';
import type { DirectPartners } from './direct-partners.js';
import { chatMessage, type DirectMessage, readDirectMessage, refusal } from './direct-stanzas.js';
import { type XmppMention, xmppToSlack } from './mentions.js';
import { puppetLocalpart, type SlackSender } from './puppets.js';
import type { SlackPeople } from './slack-people.js';

export type DirectSlack = {
  openDm: (userId: string) => Promise<string>;
  post: (channel: string, text: string, username: string) => Promise<void>;
};

export type DirectXmpp = {
  send: (stanza: Element) => Promise<void>;
};

export type DirectMessagesOptions = {
  domain: string;
  allowedDomains: ReadonlySet<string>;
  people: Pick<SlackPeople, 'find' | 'byJid'>;
  partners: Pick<DirectPartners, 'partnerOf' | 'remember'>;
  slack: DirectSlack;
  xmpp: DirectXmpp;
  logger: BridgeLogger;
};

export type SlackReplyOutcome =
  | { kind: 'sent'; to: string }
  | { kind: 'no-partner' }
  | { kind: 'not-allowed'; address: string };

const BARE_JID = /^[^\s@/<>:]+@[^\s@/<>:]+\.[^\s@/<>:]+$/;
const ADDRESS_PREFIX = /^@?(?:<mailto:([^|>]+)(?:\|[^>]*)?>|([^\s@/<>:]+@[^\s@/<>:]+)):\s*/;

export const readAddressPrefix = (text: string): { address?: string; text: string } => {
  const match = ADDRESS_PREFIX.exec(text);
  if (!match) {
    return { text };
  }
  const address = (match[1] ?? match[2]).toLowerCase();
  return BARE_JID.test(address) ? { address, text: text.slice(match[0].length) } : { text };
};

const bare = (jid: string): string => jid.split('/')[0].toLowerCase();

const domainOf = (jid: string): string => bare(jid).slice(bare(jid).indexOf('@') + 1);

export class DirectMessages {
  constructor(private readonly options: DirectMessagesOptions) {}

  isAllowed(address: string): boolean {
    return BARE_JID.test(bare(address)) && this.options.allowedDomains.has(domainOf(address));
  }

  async fromXmpp(stanza: Element): Promise<void> {
    const message = readDirectMessage(stanza, this.options.domain);
    if (!message) {
      return;
    }
    const { people, partners, slack, logger } = this.options;
    const sender = bare(message.from);
    if (!this.isAllowed(sender)) {
      logger.warn(`Refused a direct message from ${sender} to ${message.localpart}: domain not allowed`);
      await this.refuse(message, 'service-unavailable');
      return;
    }
    const person = await people.find(message.localpart);
    if (!person) {
      await this.refuse(message, 'item-not-found');
      return;
    }
    try {
      const channel = await slack.openDm(person.userId);
      const text = xmppToSlack(message.body, message.mentions, { byNick: new Map(), byJid: people.byJid() });
      await slack.post(channel, text, sender);
    } catch (error) {
      logger.error(`Unable to deliver a direct message from ${sender} to Slack user ${person.userId}`, error);
      await this.refuse(message, 'recipient-unavailable');
      return;
    }
    await partners.remember(person.userId, sender);
  }

  async fromSlack(
    sender: SlackSender,
    address: string | undefined,
    body: string,
    mentions: XmppMention[] = [],
  ): Promise<SlackReplyOutcome> {
    const { partners, xmpp, domain } = this.options;
    const to = address ?? partners.partnerOf(sender.userId);
    if (!to) {
      return { kind: 'no-partner' };
    }
    if (!this.isAllowed(to)) {
      return { kind: 'not-allowed', address: to };
    }
    await xmpp.send(chatMessage(`${puppetLocalpart(sender)}@${domain}/slackjaw`, to, body, mentions));
    await partners.remember(sender.userId, to);
    return { kind: 'sent', to };
  }

  private async refuse(message: DirectMessage, condition: Parameters<typeof refusal>[1]) {
    try {
      await this.options.xmpp.send(refusal(message, condition));
    } catch (error) {
      this.options.logger.warn(`Unable to refuse a direct message from ${message.from}`, error);
    }
  }
}

export const slackHelpReply = (
  outcome: Exclude<SlackReplyOutcome, { kind: 'sent' }>,
  allowedDomains: ReadonlySet<string>,
): string => {
  const example = `someone@${[...allowedDomains][0] ?? 'chat.example.org'}`;
  const howTo = `To message someone on XMPP, start with their address: \`${example}: hello\`. After that, your replies here go to whoever you last messaged or who last messaged you.`;
  if (outcome.kind === 'not-allowed') {
    const domains = [...allowedDomains].join(', ') || 'none';
    return `I can't message ${outcome.address}. XMPP addresses I can message are on: ${domains}.`;
  }
  return `Nobody on XMPP has messaged you through me yet. ${howTo}`;
};
