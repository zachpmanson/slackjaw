import type { Element } from '@xmpp/xml';
import type { BridgeLogger } from './bridges.js';
import type { DirectPartners } from './direct-partners.js';
import { chatFileMessage, chatMessage, type DirectMessage, readDirectMessage, refusal } from './direct-stanzas.js';
import { type XmppMention, xmppToSlack } from './mentions.js';
import { puppetLocalpart, type SlackSender } from './puppets.js';
import { type FilePuppets, type SlackFile, type SlackFileSharing, shareSlackFiles } from './slack-files.js';
import type { SlackPeople } from './slack-people.js';
import { splitSlackText } from './split-message.js';
import { relayXmppFile, type XmppFileRelay } from './xmpp-files.js';
import type { XmppFormat } from './xmpp-format.js';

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
  fileUploads: Pick<XmppFileRelay, 'files' | 'urlHosts' | 'maxBytes' | 'fetcher'>;
  fileSharing: SlackFileSharing;
  xmppFormat?: XmppFormat;
  messageLength?: number;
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

const BOT_PUPPET = /^bot-/;

export const BOT_REFUSAL_TEXT = "Slack bots can't receive direct messages";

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
    const { people, partners, slack, logger, xmppFormat } = this.options;
    const sender = bare(message.from);
    if (!this.isAllowed(sender)) {
      logger.warn(`Refused a direct message from ${sender} to ${message.localpart}: domain not allowed`);
      await this.refuse(message, 'service-unavailable');
      return;
    }
    const person = await people.find(message.localpart);
    if (!person) {
      if (BOT_PUPPET.test(message.localpart)) {
        await this.refuse(message, 'feature-not-implemented', BOT_REFUSAL_TEXT);
      } else {
        await this.refuse(message, 'item-not-found');
      }
      return;
    }
    try {
      const channel = await slack.openDm(person.userId);
      const slackUsers = { byNick: new Map(), byJid: people.byJid() };
      const sharedFile = await relayXmppFile(
        { nick: sender, body: message.body, oobUrl: message.oobUrl },
        { channel },
        {
          ...this.options.fileUploads,
          logger,
          formatCaption: (caption) => xmppToSlack(caption, [], slackUsers, undefined, xmppFormat),
        },
      );
      if (!sharedFile) {
        const body = message.body.trim() ? message.body : (message.oobUrl ?? '');
        const text = xmppToSlack(body, message.mentions, slackUsers, undefined, xmppFormat);
        for (const part of splitSlackText(text, this.options.messageLength)) {
          await slack.post(channel, part, sender);
        }
      }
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
    files: SlackFile[] = [],
  ): Promise<SlackReplyOutcome> {
    const { partners, xmpp, domain, fileSharing, logger } = this.options;
    const to = address ?? partners.partnerOf(sender.userId);
    if (!to) {
      return { kind: 'no-partner' };
    }
    if (!this.isAllowed(to)) {
      return { kind: 'not-allowed', address: to };
    }
    const from = `${puppetLocalpart(sender)}@${domain}/slackjaw`;
    if (body.trim()) {
      await xmpp.send(chatMessage(from, to, body, mentions));
    }
    if (files.length > 0) {
      await shareSlackFiles(to, sender, files, this.directFilePuppets(from), fileSharing, logger);
    }
    await partners.remember(sender.userId, to);
    return { kind: 'sent', to };
  }

  private directFilePuppets(from: string): FilePuppets {
    const { xmpp } = this.options;
    return {
      jidFor: () => from,
      speak: async (to, _sender, body) => {
        await xmpp.send(chatMessage(from, to, body));
        return undefined;
      },
      shareFile: async (to, _sender, url) => {
        await xmpp.send(chatFileMessage(from, to, url));
        return undefined;
      },
    };
  }

  private async refuse(message: DirectMessage, condition: Parameters<typeof refusal>[1], text?: string) {
    try {
      await this.options.xmpp.send(refusal(message, condition, text));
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
