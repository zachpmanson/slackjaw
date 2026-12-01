import { escapeForSlack } from './relay.js';

export const OCCUPANT_COMMAND = 'occupant^';

const SLACK_MARKUP = /<[^<>]*>/g;
const WORD = '[\\p{L}\\p{N}_]';

type Span = { start: number; end: number; nick: string };

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

const overlaps = (spans: readonly { start: number; end: number }[], start: number, end: number): boolean =>
  spans.some((span) => start < span.end && span.start < end);

export const occupantMarkup = (nick: string, typed: string): string =>
  `<!${OCCUPANT_COMMAND}${encodeURIComponent(nick)}|${typed}>`;

export const readOccupantNick = (command: string): string | undefined => {
  if (!command.startsWith(OCCUPANT_COMMAND)) {
    return undefined;
  }
  try {
    return decodeURIComponent(command.slice(OCCUPANT_COMMAND.length));
  } catch {
    return undefined;
  }
};

export const markTypedNicks = (text: string, nicks: Iterable<string>): string => {
  const sorted = [...new Set(nicks)].filter((nick) => nick.length > 0).sort((a, b) => b.length - a.length);
  if (sorted.length === 0) {
    return text;
  }
  const markup = [...text.matchAll(SLACK_MARKUP)].map((match) => ({
    start: match.index,
    end: match.index + match[0].length,
  }));
  const spans: Span[] = [];
  const claim = (start: number, end: number, nick: string) => {
    if (!overlaps(markup, start, end) && !overlaps(spans, start, end)) {
      spans.push({ start, end, nick });
    }
  };
  for (const nick of sorted) {
    const escaped = escapeRegExp(escapeForSlack(nick));
    const addressed = new RegExp(`^${escaped}(?=[:,])`, 'iu').exec(text);
    if (addressed) {
      claim(0, addressed[0].length, nick);
    }
    for (const match of text.matchAll(new RegExp(`(?<!${WORD})@${escaped}(?!${WORD})`, 'giu'))) {
      claim(match.index, match.index + match[0].length, nick);
    }
  }
  let marked = '';
  let cursor = 0;
  for (const { start, end, nick } of spans.sort((a, b) => a.start - b.start)) {
    marked += text.slice(cursor, start) + occupantMarkup(nick, text.slice(start, end));
    cursor = end;
  }
  return marked + text.slice(cursor);
};
