import { decodeSlackEntities, escapeForSlack } from './relay.js';

export type XmppMention = {
  begin: number;
  end: number;
  jid: string;
};

export type MentionedUser = {
  nick: string;
  jid: string;
};

export type SlackNames = {
  users: ReadonlyMap<string, MentionedUser>;
  channels: ReadonlyMap<string, string>;
};

const SLACK_MARKUP = /<([^<>]+)>/g;
const BROADCASTS = new Set(['here', 'channel', 'everyone']);

const codePointLength = (text: string): number => Array.from(text).length;

const splitLabel = (markup: string): [string, string | undefined] => {
  const bar = markup.indexOf('|');
  return bar === -1 ? [markup, undefined] : [markup.slice(0, bar), markup.slice(bar + 1)];
};

export const slackMentionIds = (text: string): { users: string[]; channels: string[] } => {
  const users = new Set<string>();
  const channels = new Set<string>();
  for (const [, markup] of text.matchAll(SLACK_MARKUP)) {
    const [target] = splitLabel(markup);
    if (target.startsWith('@')) {
      users.add(target.slice(1));
    } else if (target.startsWith('#')) {
      channels.add(target.slice(1));
    }
  }
  return { users: [...users], channels: [...channels] };
};

const renderSlackMarkup = (markup: string, names: SlackNames): { text: string; jid?: string } => {
  const [target, label] = splitLabel(markup);
  if (target.startsWith('@')) {
    const user = names.users.get(target.slice(1));
    return user ? { text: `@${user.nick}`, jid: user.jid } : { text: `@${label ?? target.slice(1)}` };
  }
  if (target.startsWith('#')) {
    return { text: `#${label ?? names.channels.get(target.slice(1)) ?? target.slice(1)}` };
  }
  if (target.startsWith('!')) {
    const command = target.slice(1);
    if (BROADCASTS.has(command)) {
      return { text: `@${command}` };
    }
    if (command.startsWith('subteam^')) {
      return { text: label ?? '@group' };
    }
    return { text: label ?? command };
  }
  if (label === undefined || label === target || `mailto:${label}` === target) {
    return { text: target };
  }
  return { text: `${label} (${target})` };
};

export const slackToXmpp = (text: string, names: SlackNames): { body: string; mentions: XmppMention[] } => {
  let body = '';
  const mentions: XmppMention[] = [];
  let cursor = 0;
  for (const match of text.matchAll(SLACK_MARKUP)) {
    body += decodeSlackEntities(text.slice(cursor, match.index));
    const rendered = renderSlackMarkup(decodeSlackEntities(match[1]), names);
    if (rendered.jid) {
      const begin = codePointLength(body);
      mentions.push({ begin, end: begin + codePointLength(rendered.text), jid: rendered.jid });
    }
    body += rendered.text;
    cursor = match.index + match[0].length;
  }
  body += decodeSlackEntities(text.slice(cursor));
  return { body, mentions };
};

type Span = { start: number; end: number; userId: string };

const toUtf16Index = (text: string, codePoints: number): number =>
  Array.from(text).slice(0, codePoints).join('').length;

const isBoundary = (character: string | undefined): boolean =>
  character === undefined || !/[\p{L}\p{N}_]/u.test(character);

const overlaps = (spans: Span[], start: number, end: number): boolean =>
  spans.some((span) => start < span.end && span.start < end);

export const xmppToSlack = (
  body: string,
  references: XmppMention[],
  slackUsers: { byNick: ReadonlyMap<string, string>; byJid: ReadonlyMap<string, string> },
): string => {
  const spans: Span[] = [];

  for (const reference of references) {
    const userId = slackUsers.byJid.get(reference.jid.split('/')[0].toLowerCase());
    const start = toUtf16Index(body, reference.begin);
    const end = toUtf16Index(body, reference.end);
    if (userId && start < end && !overlaps(spans, start, end)) {
      spans.push({ start, end, userId });
    }
  }

  const nicks = [...slackUsers.byNick.keys()].sort((a, b) => b.length - a.length);
  for (const nick of nicks) {
    const userId = slackUsers.byNick.get(nick) as string;
    const addressed = body.startsWith(nick) && /^[:,]/.test(body.slice(nick.length));
    if (addressed && !overlaps(spans, 0, nick.length)) {
      spans.push({ start: 0, end: nick.length, userId });
    }
    let from = 0;
    for (;;) {
      const at = body.indexOf(`@${nick}`, from);
      if (at === -1) {
        break;
      }
      const end = at + nick.length + 1;
      if (isBoundary(body[end]) && isBoundary(body[at - 1]) && !overlaps(spans, at, end)) {
        spans.push({ start: at, end, userId });
      }
      from = end;
    }
  }

  spans.sort((a, b) => a.start - b.start);
  let text = '';
  let cursor = 0;
  for (const span of spans) {
    text += `${escapeForSlack(body.slice(cursor, span.start))}<@${span.userId}>`;
    cursor = span.end;
  }
  return text + escapeForSlack(body.slice(cursor));
};
