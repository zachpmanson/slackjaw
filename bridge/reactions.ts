import { xml } from '@xmpp/component';
import type { Element } from '@xmpp/xml';
import { slackEmoji, slackEmojiName } from './emoji.js';

export const REACTIONS = 'urn:xmpp:reactions:0';
const HINTS = 'urn:xmpp:hints';
const OCCUPANT_ID = 'urn:xmpp:occupant-id:0';

export type RoomReactions = {
  room: string;
  nick: string;
  occupantId?: string;
  messageId: string;
  reactions: string[];
};

const SKIN_TONES = ['\u{1F3FB}', '\u{1F3FC}', '\u{1F3FD}', '\u{1F3FE}', '\u{1F3FF}'];
const VARIATION_SELECTOR = '\u{FE0F}';
const SKIN_TONE = /[\u{1F3FB}-\u{1F3FF}]/u;

export const reactionsMessage = (
  from: string,
  to: string,
  messageId: string,
  reactions: string[],
  id: string,
  type: 'groupchat' | 'chat' = 'groupchat',
  extra: Element[] = [],
) =>
  xml(
    'message',
    { from, to, type, id },
    xml(
      'reactions',
      { xmlns: REACTIONS, id: messageId },
      ...reactions.map((reaction) => xml('reaction', {}, reaction)),
    ),
    ...extra,
    xml('store', { xmlns: HINTS }),
  );

export const readReactions = (stanza: Element): { messageId: string; reactions: string[] } | undefined => {
  const reactions = stanza.getChild('reactions', REACTIONS);
  const messageId = String(reactions?.attrs.id ?? '');
  if (!reactions || !messageId) {
    return undefined;
  }
  const chosen = reactions
    .getChildren('reaction')
    .map((reaction) => reaction.text().trim())
    .filter((reaction) => reaction.length > 0);
  return { messageId, reactions: [...new Set(chosen)] };
};

export const readRoomReactions = (
  stanza: Element,
  ownNicks: ReadonlyMap<string, ReadonlySet<string>>,
): RoomReactions | null => {
  const read = readReactions(stanza);
  if (!stanza.is('message') || stanza.attrs.type !== 'groupchat' || !read) {
    return null;
  }
  const from = String(stanza.attrs.from ?? '');
  const slash = from.indexOf('/');
  if (slash === -1) {
    return null;
  }
  const room = from.slice(0, slash).toLowerCase();
  const nick = from.slice(slash + 1);
  const roomNicks = ownNicks.get(room);
  if (!roomNicks || roomNicks.has(nick) || stanza.getChild('delay', 'urn:xmpp:delay')) {
    return null;
  }
  const occupantId = stanza.getChild('occupant-id', OCCUPANT_ID)?.attrs.id;
  return {
    room,
    nick,
    ...(occupantId ? { occupantId: String(occupantId) } : {}),
    ...read,
  };
};

export const isReactionsMessage = (stanza: Element): boolean =>
  stanza.is('message') && !!stanza.getChild('reactions', REACTIONS);

export const slackReactionToEmoji = (name: string): string | undefined => slackEmoji(`:${name}:`);

const nameOf = (emoji: string): string | undefined => {
  const bare = emoji.replaceAll(VARIATION_SELECTOR, '');
  const [first, ...rest] = [...bare];
  for (const candidate of [emoji, bare, [first, VARIATION_SELECTOR, ...rest].join('')]) {
    const name = slackEmojiName(candidate);
    if (name) {
      return name;
    }
  }
  return undefined;
};

export const emojiToSlackReaction = (emoji: string): string | undefined => {
  const [tone, ...otherTones] = emoji.match(new RegExp(SKIN_TONE.source, 'gu')) ?? [];
  if (!tone) {
    return nameOf(emoji);
  }
  if (otherTones.length > 0) {
    return undefined;
  }
  const name = nameOf(emoji.replace(SKIN_TONE, ''));
  return name && `${name}::skin-tone-${SKIN_TONES.indexOf(tone) + 2}`;
};

export type ReactionChanges = { add: string[]; remove: string[] };

export const MESSAGES_TRACKED = 5000;

export class ReactionTally {
  private readonly messages = new Map<string, Map<string, Set<string>>>();

  constructor(private readonly limit: number = MESSAGES_TRACKED) {}

  update(message: string, sender: string, reactions: Iterable<string>): ReactionChanges {
    const senders = this.messages.get(message) ?? new Map<string, Set<string>>();
    this.messages.delete(message);
    const before = this.everyone(senders);
    const previous = senders.get(sender) ?? new Set<string>();
    const next = new Set(reactions);
    if (next.size > 0) {
      senders.set(sender, next);
    } else {
      senders.delete(sender);
    }
    const after = this.everyone(senders);
    if (senders.size > 0) {
      this.messages.set(message, senders);
      const oldest = this.messages.keys().next().value;
      if (this.messages.size > this.limit && oldest !== undefined) {
        this.messages.delete(oldest);
      }
    }
    return {
      add: [...next].filter((reaction) => !before.has(reaction)),
      remove: [...previous].filter((reaction) => !after.has(reaction)),
    };
  }

  private everyone(senders: ReadonlyMap<string, ReadonlySet<string>>): Set<string> {
    return new Set([...senders.values()].flatMap((reactions) => [...reactions]));
  }
}
