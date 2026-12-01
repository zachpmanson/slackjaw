import { slackToXmppText, stylingText, type XmppText, xmppToSlackMrkdwn } from './formatting.js';
import { markdownText } from './markdown.js';
import { decodeSlackEntities } from './relay.js';
import { type DateSettings, formatSlackDate } from './slack-dates.js';
import { readOccupantNick } from './typed-nicks.js';
import type { XmppFormat } from './xmpp-format.js';

export type XmppMention = {
  begin: number;
  end: number;
  jid: string;
};

export type MentionedUser = {
  nick: string;
  jid: string;
};

export type MentionedGroup = {
  handle: string;
  jids: readonly string[];
};

export type SlackNames = {
  users: ReadonlyMap<string, MentionedUser>;
  channels: ReadonlyMap<string, string>;
  everyone?: readonly string[];
  groups?: ReadonlyMap<string, MentionedGroup>;
  occupants?: ReadonlyMap<string, string>;
  dates?: DateSettings;
  format?: XmppFormat;
};

export type SlackTargets = {
  broadcasts: boolean;
  groups: ReadonlyMap<string, string>;
};

const SLACK_MARKUP = /<([^<>]+)>/g;
const BROADCASTS = new Set(['here', 'channel', 'everyone']);
const SUBTEAM = 'subteam^';

const XMPP_TEXT: Record<XmppFormat, XmppText> = { styling: stylingText, markdown: markdownText };

const codePointLength = (text: string): number => Array.from(text).length;

const splitLabel = (markup: string): [string, string | undefined] => {
  const bar = markup.indexOf('|');
  return bar === -1 ? [markup, undefined] : [markup.slice(0, bar), markup.slice(bar + 1)];
};

export const slackMentionIds = (
  text: string,
): { users: string[]; channels: string[]; groups: string[]; broadcast: boolean } => {
  const users = new Set<string>();
  const channels = new Set<string>();
  const groups = new Set<string>();
  let broadcast = false;
  for (const [, markup] of text.matchAll(SLACK_MARKUP)) {
    const [target] = splitLabel(decodeSlackEntities(markup));
    if (target.startsWith('@')) {
      users.add(target.slice(1));
    } else if (target.startsWith('#')) {
      channels.add(target.slice(1));
    } else if (target.startsWith(`!${SUBTEAM}`)) {
      groups.add(target.slice(SUBTEAM.length + 1));
    } else if (target.startsWith('!') && BROADCASTS.has(target.slice(1))) {
      broadcast = true;
    }
  }
  return { users: [...users], channels: [...channels], groups: [...groups], broadcast };
};

type RenderedSlackMarkup = { text: string; target?: string; jids?: readonly string[] };

const renderSlackDate = (command: string, label: string | undefined, dates: DateSettings | undefined): string => {
  const [, timestamp = '', format = '', link] = command.split('^');
  const formatted = dates && formatSlackDate(timestamp, format, dates);
  if (formatted === undefined) {
    return label ?? command;
  }
  return link ? `${formatted} (${link})` : formatted;
};

const renderSlackCommand = (command: string, label: string | undefined, names: SlackNames): RenderedSlackMarkup => {
  if (BROADCASTS.has(command)) {
    return { text: `@${command}`, target: '!everyone', jids: names.everyone };
  }
  if (command.startsWith(SUBTEAM)) {
    const group = names.groups?.get(command.slice(SUBTEAM.length));
    return { text: label ?? (group ? `@${group.handle}` : '@group'), target: `!${command}`, jids: group?.jids };
  }
  const occupantNick = readOccupantNick(command);
  if (occupantNick !== undefined) {
    const jid = names.occupants?.get(occupantNick);
    return { text: label ?? `@${occupantNick}`, target: `!${command}`, jids: jid ? [jid] : undefined };
  }
  if (command.startsWith('date^')) {
    return { text: renderSlackDate(command, label, names.dates) };
  }
  return { text: label ?? command };
};

const balancedParentheses = (text: string): boolean => {
  let depth = 0;
  for (const character of text) {
    depth += character === '(' ? 1 : character === ')' ? -1 : 0;
    if (depth < 0) {
      return false;
    }
  }
  return depth === 0;
};

const markdownLink = (url: string, label: string): string | undefined =>
  /[[\]\\\n]/.test(label) || /[\s<>]/.test(url) || !balancedParentheses(url) ? undefined : `[${label}](${url})`;

const renderSlackMarkup = (markup: string, names: SlackNames, inCode: boolean): RenderedSlackMarkup => {
  const [target, label] = splitLabel(markup);
  if (target.startsWith('@')) {
    const user = names.users.get(target.slice(1));
    return user
      ? { text: `@${user.nick}`, target: user.jid, jids: [user.jid] }
      : { text: `@${label ?? target.slice(1)}` };
  }
  if (target.startsWith('#')) {
    return { text: `#${label ?? names.channels.get(target.slice(1)) ?? target.slice(1)}` };
  }
  if (target.startsWith('!')) {
    return renderSlackCommand(target.slice(1), label, names);
  }
  if (label === undefined || label === target || `mailto:${label}` === target) {
    return { text: target };
  }
  const linked = names.format === 'markdown' && !inCode ? markdownLink(target, label) : undefined;
  return { text: linked ?? `${label} (${target})` };
};

export const slackToXmpp = (text: string, names: SlackNames): { body: string; mentions: XmppMention[] } => {
  const referenced = new Map<string, readonly string[]>();
  const { body, mentions } = slackToXmppText(
    text,
    (markup, inCode) => {
      const rendered = renderSlackMarkup(decodeSlackEntities(markup), names, inCode);
      if (inCode || !rendered.target || !rendered.jids?.length) {
        return { text: rendered.text };
      }
      referenced.set(rendered.target, rendered.jids);
      return { text: rendered.text, mention: rendered.target };
    },
    XMPP_TEXT[names.format ?? 'styling'],
  );
  return {
    body,
    mentions: mentions.flatMap(({ begin, end, id }) =>
      [...new Set(referenced.get(id))].map((jid) => ({ begin, end, jid })),
    ),
  };
};

type Span = { start: number; end: number; markup: string };

const toUtf16Index = (text: string, codePoints: number): number =>
  Array.from(text).slice(0, codePoints).join('').length;

const isBoundary = (character: string | undefined): boolean =>
  character === undefined || !/[\p{L}\p{N}_]/u.test(character);

const overlaps = (spans: Span[], start: number, end: number): boolean =>
  spans.some((span) => start < span.end && span.start < end);

const AT_WORD = /(?<![\p{L}\p{N}_])@([\p{L}\p{N}_][\p{L}\p{N}_.-]*)/gu;

const findTargetSpans = (body: string, targets: SlackTargets, spans: Span[]) => {
  for (const match of body.matchAll(AT_WORD)) {
    const word = match[1].replace(/[.-]+$/, '').toLowerCase();
    const groupId = targets.groups.get(word);
    const markup = targets.broadcasts && BROADCASTS.has(word) ? `!${word}` : groupId && `!${SUBTEAM}${groupId}`;
    const end = match.index + word.length + 1;
    if (markup && !overlaps(spans, match.index, end)) {
      spans.push({ start: match.index, end, markup });
    }
  }
};

export const xmppToSlack = (
  body: string,
  references: XmppMention[],
  slackUsers: { byNick: ReadonlyMap<string, string>; byJid: ReadonlyMap<string, string> },
  targets: SlackTargets = { broadcasts: false, groups: new Map() },
  format: XmppFormat = 'styling',
): string => {
  const spans: Span[] = [];

  for (const reference of references) {
    const userId = slackUsers.byJid.get(reference.jid.split('/')[0].toLowerCase());
    const start = toUtf16Index(body, reference.begin);
    const end = toUtf16Index(body, reference.end);
    if (userId && start < end && !overlaps(spans, start, end)) {
      spans.push({ start, end, markup: `@${userId}` });
    }
  }

  const nicks = [...slackUsers.byNick.keys()].sort((a, b) => b.length - a.length);
  for (const nick of nicks) {
    const markup = `@${slackUsers.byNick.get(nick) as string}`;
    const addressed = body.startsWith(nick) && /^[:,]/.test(body.slice(nick.length));
    if (addressed && !overlaps(spans, 0, nick.length)) {
      spans.push({ start: 0, end: nick.length, markup });
    }
    let from = 0;
    for (;;) {
      const at = body.indexOf(`@${nick}`, from);
      if (at === -1) {
        break;
      }
      const end = at + nick.length + 1;
      if (isBoundary(body[end]) && isBoundary(body[at - 1]) && !overlaps(spans, at, end)) {
        spans.push({ start: at, end, markup });
      }
      from = end;
    }
  }

  findTargetSpans(body, targets, spans);

  return xmppToSlackMrkdwn(
    body,
    spans.map(({ start, end, markup }) => ({
      begin: codePointLength(body.slice(0, start)),
      end: codePointLength(body.slice(0, end)),
      id: markup,
    })),
    XMPP_TEXT[format],
  );
};
