import { randomUUID } from 'node:crypto';
import type { Element } from '@xmpp/xml';
import type { BridgeLogger } from './bridges.js';
import { conversationKey, readConversation } from './direct-conversations.js';
import type { DirectPartners } from './direct-partners.js';
import { chatFileMessage, chatMessage, type DirectAddressing, readDirectStanza, refusal } from './direct-stanzas.js';
import { correctionOf, RETRACTION_FALLBACK, type RoomRetraction, retractionOf } from './edits.js';
import type { XmppMention } from './mentions.js';
import type { MessageIds, RelayedMessage } from './message-ids.js';
import { puppetLocalpart, puppetNick, type SlackSender } from './puppets.js';
import { type RoomReactions, reactionsMessage } from './reactions.js';
import type { RoomMessage } from './relay.js';
import { type FilePuppets, type SlackFile, type SlackFileSharing, shareSlackFiles } from './slack-files.js';
import type { SlackPeople } from './slack-people.js';
import {
  rootOfReply,
  type ThreadedText,
  type ThreadRoot,
  ThreadRoots,
  threadElement,
  threadOf,
  withReply,
} from './threads.js';

export type DirectSlack = {
  openDm: (userId: string) => Promise<string>;
  threadRoot: (channel: string, ts: string) => Promise<ThreadRoot | undefined>;
};

export type DirectToSlack = {
  relay: (message: RoomMessage) => Promise<void>;
  retract: (retraction: RoomRetraction) => Promise<void>;
  react: (reactions: RoomReactions) => Promise<void>;
};

export type DirectXmpp = {
  send: (stanza: Element) => Promise<void>;
};

export type DirectMessagesOptions = {
  domain: string;
  allowedDomains: ReadonlySet<string>;
  people: Pick<SlackPeople, 'find'>;
  partners: Pick<DirectPartners, 'partnerOf' | 'remember'>;
  slack: DirectSlack;
  toSlack: DirectToSlack;
  xmpp: DirectXmpp;
  messageIds: Pick<MessageIds, 'record' | 'bySlack'>;
  fileSharing: SlackFileSharing;
  roots?: ThreadRoots;
  logger: BridgeLogger;
};

export type SlackReplyOutcome =
  | { kind: 'sent'; to: string }
  | { kind: 'no-partner' }
  | { kind: 'not-allowed'; address: string };

export type DirectSlackMessage = { channel: string; ts?: string; thread_ts?: string };

export type DirectReactionTarget = {
  key: string;
  react: (sender: SlackSender, reactions: string[]) => Promise<void>;
};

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
  private readonly roots: ThreadRoots;

  constructor(private readonly options: DirectMessagesOptions) {
    this.roots = options.roots ?? new ThreadRoots();
  }

  isAllowed(address: string): boolean {
    return BARE_JID.test(bare(address)) && this.options.allowedDomains.has(domainOf(address));
  }

  async fromXmpp(stanza: Element): Promise<void> {
    const message = readDirectStanza(stanza, this.options.domain);
    if (!message) {
      return;
    }
    const { people, partners, slack, toSlack, logger } = this.options;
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
      const room = conversationKey(await slack.openDm(person.userId), sender);
      if (message.kind === 'retraction') {
        await toSlack.retract({ room, nick: sender, id: message.retracts, moderated: false });
        return;
      }
      if (message.kind === 'reactions') {
        await toSlack.react({ room, nick: sender, messageId: message.messageId, reactions: message.reactions });
        return;
      }
      await toSlack.relay({
        room,
        nick: sender,
        body: message.body.trim() ? message.body : (message.oobUrl ?? ''),
        mentions: message.mentions,
        ...(message.messageId ? { stanzaId: message.messageId } : {}),
        ...(message.originId ? { originId: message.originId } : {}),
        ...(message.replaces ? { replaces: message.replaces } : {}),
        ...(message.oobUrl ? { oobUrl: message.oobUrl } : {}),
        ...(message.oobDesc ? { oobDesc: message.oobDesc } : {}),
        ...(message.thread ? { thread: message.thread } : {}),
        ...(message.reply ? { reply: message.reply } : {}),
      });
    } catch (error) {
      logger.error(`Unable to deliver a direct ${message.kind} from ${sender} to Slack user ${person.userId}`, error);
      if (message.kind === 'message') {
        await this.refuse(message, 'recipient-unavailable');
      }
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
    slackMessage?: DirectSlackMessage,
  ): Promise<SlackReplyOutcome> {
    const { partners, xmpp, messageIds, fileSharing, logger } = this.options;
    const to = address ?? partners.partnerOf(sender.userId);
    if (!to) {
      return { kind: 'no-partner' };
    }
    if (!this.isAllowed(to)) {
      return { kind: 'not-allowed', address: to };
    }
    const from = this.puppetJid(sender);
    const thread = slackMessage ? threadOf(slackMessage) : undefined;
    const threadExtra = thread ? [threadElement(thread)] : [];
    let textId: string | undefined;
    if (body.trim()) {
      textId = randomUUID();
      const threaded = await this.threaded({ body, mentions, extra: threadExtra }, from, to, slackMessage);
      await xmpp.send(chatMessage(from, to, threaded.body, threaded.mentions, textId, threaded.extra));
      this.rememberRoot(sender, body, slackMessage);
    }
    const fileId =
      files.length > 0
        ? await shareSlackFiles(to, sender, files, this.directFilePuppets(from), fileSharing, logger, threadExtra, body)
        : undefined;
    await partners.remember(sender.userId, to);
    const stanzaId = textId ?? fileId;
    if (slackMessage?.ts && stanzaId) {
      const threadTs = rootOfReply(slackMessage);
      await messageIds
        .record({
          room: conversationKey(slackMessage.channel, to),
          stanzaId,
          ...(textId ? { originId: textId } : {}),
          channel: slackMessage.channel,
          ts: slackMessage.ts,
          ...(threadTs ? { threadTs } : {}),
        })
        .catch((error) => logger.warn('Unable to save message IDs', error));
    }
    return { kind: 'sent', to };
  }

  async correctFromSlack(
    sender: SlackSender,
    slackMessage: DirectSlackMessage,
    body: string,
    mentions: XmppMention[],
  ): Promise<void> {
    const relayed = this.relayedFromSlack(slackMessage.channel, slackMessage.ts);
    if (!relayed?.message.originId) {
      return;
    }
    const from = this.puppetJid(sender);
    const { partner } = relayed;
    const thread = threadOf(slackMessage);
    const threaded = await this.threaded(
      { body, mentions, extra: thread ? [threadElement(thread)] : [] },
      from,
      partner,
      slackMessage,
    );
    await this.options.xmpp.send(
      chatMessage(from, partner, threaded.body, threaded.mentions, randomUUID(), [
        ...threaded.extra,
        correctionOf(relayed.message.originId),
      ]),
    );
    this.rememberRoot(sender, body, slackMessage);
  }

  async retractFromSlack(sender: SlackSender, channel: string, ts: string): Promise<void> {
    const relayed = this.relayedFromSlack(channel, ts);
    if (!relayed) {
      return;
    }
    await this.options.xmpp.send(
      chatMessage(
        this.puppetJid(sender),
        relayed.partner,
        RETRACTION_FALLBACK,
        [],
        randomUUID(),
        retractionOf(relayed.message.stanzaId),
      ),
    );
  }

  reactionTarget(channel: string, ts: string): DirectReactionTarget | undefined {
    const relayed = this.relayedIn(channel, ts);
    if (!relayed) {
      return undefined;
    }
    const { message, partner } = relayed;
    return {
      key: `${message.room} ${message.stanzaId}`,
      react: async (sender, reactions) => {
        await this.options.xmpp.send(
          reactionsMessage(this.puppetJid(sender), partner, message.stanzaId, reactions, randomUUID(), 'chat'),
        );
      },
    };
  }

  private relayedIn(channel: string, ts: string | undefined): { message: RelayedMessage; partner: string } | undefined {
    const message = ts ? this.options.messageIds.bySlack(channel, ts) : undefined;
    const conversation = message && readConversation(message.room);
    if (!message || conversation?.channel !== channel || !this.isAllowed(conversation.partner)) {
      return undefined;
    }
    return { message, partner: conversation.partner };
  }

  private relayedFromSlack(channel: string, ts: string | undefined) {
    const relayed = this.relayedIn(channel, ts);
    return relayed && !relayed.message.sender ? relayed : undefined;
  }

  private puppetJid(sender: SlackSender): string {
    return `${puppetLocalpart(sender)}@${this.options.domain}/slackjaw`;
  }

  private async threaded(
    text: ThreadedText,
    from: string,
    to: string,
    slackMessage: DirectSlackMessage | undefined,
  ): Promise<ThreadedText> {
    const rootTs = slackMessage && rootOfReply(slackMessage);
    const rootIds = slackMessage && rootTs ? this.options.messageIds.bySlack(slackMessage.channel, rootTs) : undefined;
    if (!slackMessage || !rootTs || !rootIds || rootIds.room !== conversationKey(slackMessage.channel, to)) {
      return text;
    }
    const root = await this.roots
      .find(slackMessage.channel, rootTs, () => this.options.slack.threadRoot(slackMessage.channel, rootTs))
      .catch(() => undefined);
    return root ? withReply(text, { to: rootIds.sender ? to : bare(from), id: rootIds.stanzaId, root }) : text;
  }

  private rememberRoot(sender: SlackSender, body: string, slackMessage: DirectSlackMessage | undefined) {
    if (slackMessage?.ts && !rootOfReply(slackMessage)) {
      this.roots.remember(slackMessage.channel, slackMessage.ts, { nick: puppetNick(sender), text: body });
    }
  }

  private directFilePuppets(from: string): FilePuppets {
    const { xmpp } = this.options;
    return {
      jidFor: () => from,
      speak: async (to, _sender, body, _mentions, extra) => {
        const id = randomUUID();
        await xmpp.send(chatMessage(from, to, body, [], id, extra));
        return id;
      },
      shareFile: async (to, _sender, url, extra, desc) => {
        const id = randomUUID();
        await xmpp.send(chatFileMessage(from, to, url, id, extra, desc));
        return id;
      },
    };
  }

  private async refuse(message: DirectAddressing, condition: Parameters<typeof refusal>[1], text?: string) {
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
