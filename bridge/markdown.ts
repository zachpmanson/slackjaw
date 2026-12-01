import {
  type Block,
  type Cell,
  CODE,
  type Dialect,
  EMPHASIS,
  type Fix,
  isWhitespace,
  persistentSlackDialect,
  type SourceLine,
  STRIKE,
  STRONG,
  type Token,
  urlEnd,
  type XmppText,
} from './formatting.js';
import { escapeForSlack } from './relay.js';

const MARKDOWN_MARKERS: ReadonlyMap<number, string> = new Map([
  [STRONG, '**'],
  [EMPHASIS, '*'],
  [STRIKE, '~~'],
  [CODE, '`'],
]);

type MarkdownLink = { start: number; labelStart: number; labelEnd: number; end: number; url: string };

type Match = { opener: number[]; closer: number[] };

export type MarkdownInline = {
  styles: number[];
  hidden: boolean[];
  matchOf: (number | undefined)[];
  matches: Match[];
  markers: (Record<number, string> | undefined)[];
  links: MarkdownLink[];
};

type Run = { char: string; start: number; length: number; size: number; canOpen: boolean; canClose: boolean };

type Bracket = { start: number; labelStart: number; image: boolean; active: boolean; runs: number };

const ASCII_PUNCTUATION = /^[!-/:-@[-`{-~]$/;
const AUTOLINK = /^<([A-Za-z][A-Za-z0-9+.-]{1,31}:[^\s<>]*)>/;
const EMAIL_AUTOLINK =
  /^<([a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*)>/;
const DELIMITERS = new Set(['*', '_', '~']);

const isSpace = (character: string | undefined): boolean => character === undefined || isWhitespace(character);

const isPunctuation = (character: string | undefined): boolean =>
  character !== undefined && /^[\p{P}\p{S}]$/u.test(character);

const isEscape = (chars: readonly string[], index: number): boolean =>
  chars[index] === '\\' && ASCII_PUNCTUATION.test(chars[index + 1] ?? '');

const runLength = (chars: readonly string[], start: number): number => {
  let end = start;
  while (chars[end] === chars[start]) {
    end++;
  }
  return end - start;
};

const withoutEscapes = (text: string): string => text.replace(/\\([!-/:-@[-`{-~])/g, '$1');

const skipSpaces = (chars: readonly string[], from: number): number => {
  let index = from;
  while (chars[index] === ' ' || chars[index] === '\t') {
    index++;
  }
  return index;
};

const readDestination = (chars: readonly string[], from: number): { url: string; end: number } | undefined => {
  let index = from;
  const start = index;
  if (chars[index] === '<') {
    index++;
    while (index < chars.length && chars[index] !== '>') {
      if (chars[index] === '<') {
        return undefined;
      }
      index += isEscape(chars, index) ? 2 : 1;
    }
    return index < chars.length
      ? { url: withoutEscapes(chars.slice(start + 1, index).join('')), end: index + 1 }
      : undefined;
  }
  let depth = 0;
  while (index < chars.length && !isSpace(chars[index]) && !/^\p{Cc}$/u.test(chars[index])) {
    if (isEscape(chars, index)) {
      index += 2;
      continue;
    }
    if (chars[index] === '(') {
      depth++;
    } else if (chars[index] === ')') {
      if (depth === 0) {
        break;
      }
      depth--;
    }
    index++;
  }
  return depth === 0 ? { url: withoutEscapes(chars.slice(start, index).join('')), end: index } : undefined;
};

const TITLE_CLOSERS: Record<string, string> = { '"': '"', "'": "'", '(': ')' };

const readTitle = (chars: readonly string[], from: number): number | undefined => {
  const closer = TITLE_CLOSERS[chars[from]];
  if (!closer) {
    return from;
  }
  let index = from + 1;
  while (index < chars.length && chars[index] !== closer) {
    index += isEscape(chars, index) ? 2 : 1;
  }
  return index < chars.length ? index + 1 : undefined;
};

const readInlineLink = (chars: readonly string[], from: number): { url: string; end: number } | undefined => {
  if (chars[from] !== '(') {
    return undefined;
  }
  const destination = readDestination(chars, skipSpaces(chars, from + 1));
  if (!destination) {
    return undefined;
  }
  const afterDestination = skipSpaces(chars, destination.end);
  const afterTitle =
    afterDestination > destination.end || chars[afterDestination] === ')'
      ? readTitle(chars, afterDestination)
      : undefined;
  if (afterTitle === undefined) {
    return undefined;
  }
  const close = skipSpaces(chars, afterTitle);
  return chars[close] === ')' ? { url: destination.url, end: close + 1 } : undefined;
};

const readAutolink = (chars: readonly string[], from: number): MarkdownLink | undefined => {
  const ahead = chars.slice(from, from + 2048).join('');
  const uri = AUTOLINK.exec(ahead);
  const email = uri ? undefined : EMAIL_AUTOLINK.exec(ahead);
  const match = uri ?? email;
  if (!match) {
    return undefined;
  }
  const length = Array.from(match[0]).length;
  return {
    start: from,
    labelStart: from + 1,
    labelEnd: from + length - 1,
    end: from + length,
    url: email ? `mailto:${match[1]}` : match[1],
  };
};

const closingCodeRun = (chars: readonly string[], from: number, length: number): number => {
  let index = from;
  while (index < chars.length) {
    if (chars[index] !== '`') {
      index++;
      continue;
    }
    const run = runLength(chars, index);
    if (run === length) {
      return index;
    }
    index += run;
  }
  return -1;
};

const flanking = (chars: readonly string[], start: number, length: number) => {
  const before = chars[start - 1];
  const after = chars[start + length];
  const left = !isSpace(after) && (!isPunctuation(after) || isSpace(before) || isPunctuation(before));
  const right = !isSpace(before) && (!isPunctuation(before) || isSpace(after) || isPunctuation(after));
  if (chars[start] === '_') {
    return {
      canOpen: left && (!right || isPunctuation(before)),
      canClose: right && (!left || isPunctuation(after)),
    };
  }
  return { canOpen: left, canClose: right };
};

const breaksRuleOfThree = (opener: Run, closer: Run): boolean =>
  (opener.canClose || closer.canOpen) &&
  (opener.size + closer.size) % 3 === 0 &&
  (opener.size % 3 !== 0 || closer.size % 3 !== 0);

const range = (from: number, to: number): number[] => Array.from({ length: to - from }, (_, at) => from + at);

export const scanMarkdownInline = (chars: readonly string[]): MarkdownInline => {
  const styles: number[] = new Array(chars.length).fill(0);
  const hidden: boolean[] = new Array(chars.length).fill(false);
  const matchOf: (number | undefined)[] = new Array(chars.length).fill(undefined);
  const markers: (Record<number, string> | undefined)[] = new Array(chars.length).fill(undefined);
  const matches: Match[] = [];
  const links: MarkdownLink[] = [];
  const runs: Run[] = [];
  const brackets: Bracket[] = [];

  const match = (opener: number[], closer: number[], flag: number, from: number, to: number) => {
    const id = matches.push({ opener, closer }) - 1;
    for (const index of [...opener, ...closer]) {
      hidden[index] = true;
      matchOf[index] = id;
    }
    const marker = opener.map((index) => chars[index]).join('');
    for (let index = from; index < to; index++) {
      styles[index] |= flag;
      if (markers[index]?.[flag] === undefined) {
        markers[index] = { ...markers[index], [flag]: marker };
      }
    }
  };

  const findOpener = (current: number, bottom: number): number => {
    const closer = runs[current];
    for (let index = current - 1; index >= bottom; index--) {
      const opener = runs[index];
      if (opener.char !== closer.char || !opener.canOpen) {
        continue;
      }
      if (closer.char === '~' ? opener.length === closer.length : !breaksRuleOfThree(opener, closer)) {
        return index;
      }
    }
    return -1;
  };

  const processEmphasis = (bottom: number) => {
    let current = bottom;
    while (current < runs.length) {
      const closer = runs[current];
      const found = closer.canClose ? findOpener(current, bottom) : -1;
      if (found === -1) {
        current++;
        continue;
      }
      const opener = runs[found];
      const use = closer.char === '~' ? closer.length : opener.length >= 2 && closer.length >= 2 ? 2 : 1;
      const flag = closer.char === '~' ? STRIKE : use === 2 ? STRONG : EMPHASIS;
      const openerEnd = opener.start + opener.length;
      match(range(openerEnd - use, openerEnd), range(closer.start, closer.start + use), flag, openerEnd, closer.start);
      opener.length -= use;
      closer.start += use;
      closer.length -= use;
      runs.splice(found + 1, current - found - 1);
      current = found + 1;
      if (opener.length === 0) {
        runs.splice(found, 1);
        current--;
      }
      if (closer.length === 0) {
        runs.splice(current, 1);
      }
    }
    runs.length = Math.min(runs.length, bottom);
  };

  let index = 0;
  while (index < chars.length) {
    const character = chars[index];
    if (isEscape(chars, index)) {
      hidden[index] = true;
      index += 2;
      continue;
    }
    if (character === '`') {
      const length = runLength(chars, index);
      const closer = closingCodeRun(chars, index + length, length);
      if (closer === -1) {
        index += length;
        continue;
      }
      const id = matches.push({ opener: range(index, index + length), closer: range(closer, closer + length) }) - 1;
      for (const at of [...range(index, index + length), ...range(closer, closer + length)]) {
        hidden[at] = true;
        matchOf[at] = id;
      }
      const marker = '`'.repeat(length);
      for (let at = index + length; at < closer; at++) {
        styles[at] |= CODE;
        markers[at] = { [CODE]: marker };
      }
      index = closer + length;
      continue;
    }
    if (character === '<') {
      const autolink = readAutolink(chars, index);
      if (autolink) {
        links.push(autolink);
        index = autolink.end;
        continue;
      }
    }
    const urlStop = urlEnd(chars, index);
    if (urlStop > index) {
      const bracket = brackets.length > 0 ? chars.indexOf(']', index) : -1;
      index = bracket !== -1 && bracket < urlStop ? bracket : urlStop;
      continue;
    }
    if (DELIMITERS.has(character)) {
      const length = runLength(chars, index);
      if (character !== '~' || length <= 2) {
        runs.push({ char: character, start: index, length, size: length, ...flanking(chars, index, length) });
      }
      index += length;
      continue;
    }
    if (character === '[' || (character === '!' && chars[index + 1] === '[')) {
      const image = character === '!';
      const labelStart = index + (image ? 2 : 1);
      brackets.push({ start: index, labelStart, image, active: true, runs: runs.length });
      index = labelStart;
      continue;
    }
    if (character === ']') {
      const bracket = brackets.pop();
      const link = bracket?.active ? readInlineLink(chars, index + 1) : undefined;
      if (!bracket || !link) {
        index++;
        continue;
      }
      processEmphasis(bracket.runs);
      links.push({
        start: bracket.start,
        labelStart: bracket.labelStart,
        labelEnd: index,
        end: link.end,
        url: link.url,
      });
      if (!bracket.image) {
        for (const earlier of brackets) {
          earlier.active = earlier.image;
        }
      }
      index = link.end;
      continue;
    }
    index++;
  }
  processEmphasis(0);
  links.sort((a, b) => a.start - b.start);
  return { styles, hidden, matchOf, matches, markers, links };
};

const flagsOf = (style: number): number[] => [STRONG, EMPHASIS, STRIKE, CODE].filter((flag) => style & flag);

const markdownMismatch = (cells: readonly Cell[], tokens: readonly Token[]): Fix | undefined => {
  const chars: string[] = [];
  const firstChar: number[] = [];
  for (const token of tokens) {
    firstChar.push(chars.length);
    chars.push(...Array.from(token.text));
  }
  firstChar.push(chars.length);
  const inline = scanMarkdownInline(chars);
  let literal = false;
  for (const [index, token] of tokens.entries()) {
    const own = range(firstChar[index], firstChar[index + 1]);
    if (token.flag !== undefined) {
      if (own.some((at) => inline.matchOf[at] === undefined)) {
        return { demote: token.cell, flag: token.flag };
      }
      continue;
    }
    if (own.length === 0) {
      continue;
    }
    if (own.some((at) => inline.matchOf[at] !== undefined)) {
      literal = true;
      continue;
    }
    const wanted = cells[token.cell].style;
    const missing = wanted & ~inline.styles[own[0]];
    if (missing) {
      return { demote: token.cell, flag: flagsOf(missing)[0] };
    }
  }
  return literal ? { literal: true } : undefined;
};

const markdownDialect: Dialect = { markers: MARKDOWN_MARKERS, mismatch: markdownMismatch };

const slackUrl = (url: string): string => escapeForSlack(url).replaceAll('|', '%7C').replaceAll(' ', '%20');

const slackLink = (url: string, label: string): string => {
  if (!url) {
    return escapeForSlack(label);
  }
  return label && label !== url ? `<${slackUrl(url)}|${escapeForSlack(label)}>` : `<${slackUrl(url)}>`;
};

const labelText = (chars: readonly string[], inline: MarkdownInline, from: number, to: number): string => {
  let text = '';
  let index = from;
  while (index < to) {
    const nested = inline.links.find((link) => link.start === index);
    if (nested) {
      text += labelText(chars, inline, nested.labelStart, nested.labelEnd);
      index = nested.end;
      continue;
    }
    if (!inline.hidden[index]) {
      text += chars[index];
    }
    index++;
  }
  return text.trim();
};

const inlineCells = (chars: readonly string[], offset: number, extra = 0): Cell[] => {
  const inline = scanMarkdownInline(chars);
  const linkAt = new Map(inline.links.map((link) => [link.start, link]));
  const extraMarkers = extra ? { [extra]: '' } : {};
  const cells: Cell[] = [];
  let index = 0;
  while (index < chars.length) {
    const link = linkAt.get(index);
    if (link) {
      cells.push({
        text: slackLink(link.url, labelText(chars, inline, link.labelStart, link.labelEnd)),
        style: inline.styles[index] | extra,
        raw: true,
      });
      index = link.end;
      continue;
    }
    if (!inline.hidden[index]) {
      cells.push({
        text: chars[index],
        style: inline.styles[index] | extra,
        source: offset + index,
        markers: { ...extraMarkers, ...inline.markers[index] },
      });
    }
    index++;
  }
  return cells;
};

const plainCells = ({ chars, offset }: SourceLine): Cell[] =>
  chars.map((text, at) => ({ text, style: 0, source: offset + at }));

const leadingSpaces = (chars: readonly string[]): number => {
  let count = 0;
  while (chars[count] === ' ' || chars[count] === '\t') {
    count++;
  }
  return count;
};

const isQuoted = ({ chars }: SourceLine): boolean => {
  const indent = leadingSpaces(chars);
  return indent <= 3 && chars[indent] === '>';
};

const unquote = ({ chars, offset }: SourceLine): SourceLine => {
  const marker = leadingSpaces(chars);
  const skip = marker + 1 + (chars[marker + 1] === ' ' ? 1 : 0);
  return { chars: chars.slice(skip), offset: offset + skip };
};

const FENCE_OPEN = /^([ \t]*)(`{3,}|~{3,})(.*)$/;
const FENCE_CLOSE = /^[ \t]*(`{3,}|~{3,})[ \t]*$/;
const THEMATIC_BREAK = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+|$)/;
const BULLET = /^([ \t]*)[-*+]([ \t]+)(?=\S)/;

const fenceOpening = (text: string): { indent: number; fence: string } | undefined => {
  const match = FENCE_OPEN.exec(text);
  if (!match || (match[2][0] === '`' && match[3].includes('`'))) {
    return undefined;
  }
  return { indent: match[1].length, fence: match[2] };
};

const closesFence = (text: string, fence: string): boolean => {
  const match = FENCE_CLOSE.exec(text);
  return !!match && match[1][0] === fence[0] && match[1].length >= fence.length;
};

const withoutIndent = (chars: readonly string[], indent: number): string =>
  chars.slice(Math.min(indent, leadingSpaces(chars))).join('');

const headingCells = (line: SourceLine, markerEnd: number): Cell[] => {
  let end = line.chars.length;
  while (end > markerEnd && isWhitespace(line.chars[end - 1])) {
    end--;
  }
  let closing = end;
  while (closing > markerEnd && line.chars[closing - 1] === '#') {
    closing--;
  }
  if (closing < end && (closing === markerEnd || isWhitespace(line.chars[closing - 1]))) {
    end = closing;
    while (end > markerEnd && isWhitespace(line.chars[end - 1])) {
      end--;
    }
  }
  return inlineCells(line.chars.slice(markerEnd, end), line.offset + markerEnd, STRONG);
};

const lineCells = (line: SourceLine): Cell[] => {
  const text = line.chars.join('');
  if (THEMATIC_BREAK.test(text)) {
    return plainCells(line);
  }
  const heading = HEADING.exec(text);
  if (heading) {
    return headingCells(line, heading[0].length);
  }
  const bullet = BULLET.exec(text);
  if (bullet) {
    const marker = bullet[1].length;
    const rest = bullet[0].length;
    return [
      ...plainCells({ chars: line.chars.slice(0, marker), offset: line.offset }),
      { text: '•', style: 0 },
      ...plainCells({ chars: line.chars.slice(marker + 1, rest), offset: line.offset + marker + 1 }),
      ...inlineCells(line.chars.slice(rest), line.offset + rest),
    ];
  }
  return inlineCells(line.chars, line.offset);
};

const parseMarkdownBlocks = (lines: readonly SourceLine[], quote: number): Block[] => {
  const blocks: Block[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    const opening = fenceOpening(line.chars.join(''));
    if (opening) {
      let end = index + 1;
      while (end < lines.length && !closesFence(lines[end].chars.join(''), opening.fence)) {
        end++;
      }
      blocks.push({
        quote,
        pre: true,
        lines: lines.slice(index + 1, end).map((content) => withoutIndent(content.chars, opening.indent)),
      });
      index = end + 1;
      continue;
    }
    if (isQuoted(line)) {
      let end = index;
      while (end < lines.length && isQuoted(lines[end])) {
        end++;
      }
      blocks.push(...parseMarkdownBlocks(lines.slice(index, end).map(unquote), quote + 1));
      index = end;
      continue;
    }
    blocks.push({ quote, pre: false, cells: lineCells(line) });
    index++;
  }
  return blocks;
};

export const markdownText: XmppText = {
  dialect: markdownDialect,
  slack: persistentSlackDialect,
  parseBlocks: (lines) => parseMarkdownBlocks(lines, 0),
};
