import { SLACK_EMOJI_CODE, slackEmoji } from './emoji.js';
import { decodeSlackEntities, escapeForSlack } from './relay.js';

export const STRONG = 1;
export const EMPHASIS = 2;
export const STRIKE = 4;
export const CODE = 8;

const MARKERS: ReadonlyArray<readonly [number, string]> = [
  [STRONG, '*'],
  [EMPHASIS, '_'],
  [STRIKE, '~'],
  [CODE, '`'],
];
const FLAG_OF_MARKER = new Map(MARKERS.map(([flag, marker]) => [marker, flag]));
const MARKER_OF_FLAG = new Map(MARKERS);
const TRIMMED_FLAGS = [STRONG, EMPHASIS, STRIKE];

const FENCE = '```';

export type Cell = {
  text: string;
  style: number;
  mention?: string;
  mentionStart?: boolean;
  source?: number;
  markers?: Readonly<Record<number, string>>;
  raw?: boolean;
};

export type Block = { quote: number } & ({ pre: false; cells: Cell[] } | { pre: true; lines: string[] });

export type TextMention = { begin: number; end: number; id: string };

export type RenderedMarkup = { text: string; mention?: string };

type Directive = { opener: boolean; partner: number };
type Parsed = { styles: number[]; directives: (Directive | undefined)[] };

export type Token = { text: string; cell: number; flag?: number; partner?: number };

export type Fix = { literal: true } | { demote: number; flag: number };

export type Dialect = {
  markers: ReadonlyMap<number, string>;
  mismatch: (cells: readonly Cell[], tokens: readonly Token[]) => Fix | undefined;
};

export type SourceLine = { chars: string[]; offset: number };

export type XmppText = {
  dialect: Dialect;
  slack: Dialect;
  parseBlocks: (lines: readonly SourceLine[]) => Block[];
};

export const isWhitespace = (character: string | undefined): boolean =>
  character !== undefined && /^[\p{White_Space}\p{Z}]$/u.test(character);

const isWord = (character: string | undefined): boolean =>
  character !== undefined && /^[\p{L}\p{N}_]$/u.test(character);

const codePointLength = (text: string): number => Array.from(text).length;

const emptyParse = (length: number): Parsed => ({
  styles: new Array(length).fill(0),
  directives: new Array(length).fill(undefined),
});

const pair = (parsed: Parsed, opener: number, closer: number) => {
  parsed.directives[opener] = { opener: true, partner: closer };
  parsed.directives[closer] = { opener: false, partner: opener };
};

export const parseXmppSpans = (chars: readonly string[]): Parsed => {
  const parsed = emptyParse(chars.length);
  const canOpen = (index: number, from: number, parentMarker: string | undefined): boolean => {
    if (chars[index + 1] === undefined || isWhitespace(chars[index + 1])) {
      return false;
    }
    if (index === 0 || isWhitespace(chars[index - 1])) {
      return true;
    }
    return index === from && parentMarker !== undefined && parentMarker !== chars[index];
  };
  const findCloser = (opener: number, to: number): number => {
    for (let index = opener + 2; index < to; index++) {
      if (chars[index] === chars[opener] && !isWhitespace(chars[index - 1])) {
        return index;
      }
    }
    return -1;
  };
  const walk = (from: number, to: number, style: number, parentMarker: string | undefined) => {
    let index = from;
    while (index < to) {
      const flag = FLAG_OF_MARKER.get(chars[index]);
      const closer = flag !== undefined && canOpen(index, from, parentMarker) ? findCloser(index, to) : -1;
      if (flag === undefined || closer === -1) {
        parsed.styles[index] = style;
        index++;
        continue;
      }
      pair(parsed, index, closer);
      if (flag === CODE) {
        parsed.styles.fill(style | CODE, index + 1, closer);
      } else {
        walk(index + 1, closer, style | flag, chars[index]);
      }
      index = closer + 1;
    }
  };
  walk(0, chars.length, 0, undefined);
  return parsed;
};

const URL_SCHEMES = ['https://', 'http://', 'ftp://', 'mailto:'];
const URL_TRAILING = /^[.,;:!?)'"*_~`]$/;

export const urlEnd = (chars: readonly string[], start: number): number => {
  if (isWord(chars[start - 1])) {
    return -1;
  }
  const ahead = chars
    .slice(start, start + 8)
    .join('')
    .toLowerCase();
  if (!URL_SCHEMES.some((scheme) => ahead.startsWith(scheme))) {
    return -1;
  }
  let end = start;
  while (end < chars.length && !isWhitespace(chars[end]) && chars[end] !== '<' && chars[end] !== '>') {
    end++;
  }
  while (end > start && URL_TRAILING.test(chars[end - 1])) {
    end--;
  }
  return end;
};

const slackOpaqueRanges = (chars: readonly string[]): Map<number, { end: number; code: boolean }> => {
  const ranges = new Map<number, { end: number; code: boolean }>();
  let index = 0;
  while (index < chars.length) {
    if (chars[index] === '`') {
      const closer = chars.indexOf('`', index + 1);
      if (closer === -1) {
        index++;
        continue;
      }
      if (closer > index + 1) {
        ranges.set(index, { end: closer + 1, code: true });
        index = closer + 1;
        continue;
      }
      index = closer;
      continue;
    }
    const end = urlEnd(chars, index);
    if (end > index) {
      ranges.set(index, { end, code: false });
      index = end;
      continue;
    }
    index++;
  }
  return ranges;
};

export const parseSlackSpans = (chars: readonly string[]): Parsed => {
  const parsed = emptyParse(chars.length);
  const opaque = slackOpaqueRanges(chars);
  const canOpen = (index: number): boolean =>
    !isWord(chars[index - 1]) &&
    chars[index + 1] !== undefined &&
    !isWhitespace(chars[index + 1]) &&
    chars[index + 1] !== chars[index];
  const findCloser = (opener: number, to: number): number => {
    let index = opener + 1;
    while (index < to) {
      const range = opaque.get(index);
      if (range) {
        index = range.end;
        continue;
      }
      if (chars[index] === chars[opener]) {
        return !isWhitespace(chars[index - 1]) && !isWord(chars[index + 1]) ? index : -1;
      }
      index++;
    }
    return -1;
  };
  const walk = (from: number, to: number, style: number) => {
    let index = from;
    while (index < to) {
      const range = opaque.get(index);
      if (range) {
        if (range.code) {
          pair(parsed, index, range.end - 1);
          parsed.styles.fill(style | CODE, index + 1, range.end - 1);
        } else {
          parsed.styles.fill(style, index, range.end);
        }
        index = range.end;
        continue;
      }
      const flag = FLAG_OF_MARKER.get(chars[index]);
      const closer = flag !== undefined && flag !== CODE && canOpen(index) ? findCloser(index, to) : -1;
      if (flag === undefined || closer === -1) {
        parsed.styles[index] = style;
        index++;
        continue;
      }
      pair(parsed, index, closer);
      walk(index + 1, closer, style | flag);
      index = closer + 1;
    }
  };
  walk(0, chars.length, 0);
  return parsed;
};

const trimStyles = (cells: Cell[]): Cell[] => {
  const trimmed = cells.map((cell) => ({ ...cell }));
  for (const flag of TRIMMED_FLAGS) {
    let start = 0;
    while (start < trimmed.length) {
      if (!(trimmed[start].style & flag)) {
        start++;
        continue;
      }
      let end = start;
      while (end < trimmed.length && trimmed[end].style & flag) {
        end++;
      }
      for (let index = start; index < end && isWhitespace(trimmed[index].text); index++) {
        trimmed[index].style &= ~flag;
      }
      for (let index = end - 1; index >= start && isWhitespace(trimmed[index].text); index--) {
        trimmed[index].style &= ~flag;
      }
      start = end;
    }
  }
  return trimmed;
};

const runLength = (cells: readonly Cell[], from: number, flag: number): number => {
  let end = from;
  while (end < cells.length && cells[end].style & flag) {
    end++;
  }
  return end - from;
};

const renderTokens = (cells: readonly Cell[], markers: ReadonlyMap<number, string>): Token[] => {
  const tokens: Token[] = [];
  const open: { flag: number; at: number }[] = [];
  const close = () => {
    const opener = open.pop() as { flag: number; at: number };
    tokens[opener.at].partner = tokens.length;
    tokens.push({
      text: markers.get(opener.flag) as string,
      cell: tokens[opener.at].cell,
      flag: opener.flag,
      partner: opener.at,
    });
  };
  cells.forEach((cell, index) => {
    let keep = 0;
    while (keep < open.length && cell.style & open[keep].flag) {
      keep++;
    }
    const opensOtherThanCode = MARKERS.some(
      ([flag]) => flag !== CODE && cell.style & flag && !open.slice(0, keep).some((entry) => entry.flag === flag),
    );
    if (keep > 0 && open[keep - 1].flag === CODE && opensOtherThanCode) {
      keep--;
    }
    while (open.length > keep) {
      close();
    }
    const opening = MARKERS.filter(([flag]) => cell.style & flag && !open.some((entry) => entry.flag === flag)).sort(
      ([a], [b]) => Number(a === CODE) - Number(b === CODE) || runLength(cells, index, b) - runLength(cells, index, a),
    );
    for (const [flag] of opening) {
      open.push({ flag, at: tokens.length });
      tokens.push({ text: markers.get(flag) as string, cell: index, flag });
    }
    tokens.push({ text: cell.text, cell: index });
  });
  while (open.length > 0) {
    close();
  }
  return tokens;
};

const demote = (cells: Cell[], index: number, flag: number, sourceMarkers: ReadonlyMap<number, string>): Cell[] => {
  let start = index;
  while (start > 0 && cells[start - 1].style & flag) {
    start--;
  }
  let end = index;
  while (end < cells.length && cells[end].style & flag) {
    end++;
  }
  const marker = Array.from(cells[start].markers?.[flag] ?? (sourceMarkers.get(flag) as string));
  return [
    ...cells.slice(0, start),
    ...marker.map((text) => ({ text, style: cells[start].style & ~flag })),
    ...cells.slice(start, end).map((cell) => ({ ...cell, style: cell.style & ~flag })),
    ...marker.map((text) => ({ text, style: cells[end - 1].style & ~flag })),
    ...cells.slice(end),
  ];
};

const lowestFlag = (style: number): number => style & -style;

const findPersistentMismatch = (cells: readonly Cell[], tokens: readonly Token[], parsed: Parsed): Fix | undefined => {
  let literal = false;
  for (const [index, token] of tokens.entries()) {
    const directive = parsed.directives[index];
    if (token.flag !== undefined) {
      if (directive?.partner !== token.partner) {
        return { demote: token.cell, flag: token.flag };
      }
      continue;
    }
    if (directive) {
      const opener = tokens[directive.opener ? index : directive.partner];
      if (opener.flag !== undefined) {
        return { demote: opener.cell, flag: opener.flag };
      }
      literal = true;
      continue;
    }
    const missing = cells[token.cell].style & ~parsed.styles[index];
    if (missing) {
      return { demote: token.cell, flag: lowestFlag(missing) };
    }
  }
  return literal ? { literal: true } : undefined;
};

const findMismatch = (cells: readonly Cell[], tokens: readonly Token[], parsed: Parsed): Fix | undefined => {
  for (const [index, token] of tokens.entries()) {
    const directive = parsed.directives[index];
    if (token.flag !== undefined) {
      if (directive?.partner !== token.partner) {
        return { demote: token.cell, flag: token.flag };
      }
      continue;
    }
    if (directive) {
      const opener = tokens[directive.opener ? index : directive.partner];
      return opener.flag === undefined ? { literal: true } : { demote: opener.cell, flag: opener.flag };
    }
    const style = cells[token.cell].style;
    if (parsed.styles[index] !== style && style !== 0) {
      return { demote: token.cell, flag: style & -style };
    }
  }
  return undefined;
};

const MAX_FIXES = 1000;

type Rendered = { text: string; cell?: Cell };

const renderLine = (
  cells: readonly Cell[],
  dialect: Dialect,
  sourceMarkers: ReadonlyMap<number, string>,
): Rendered[] => {
  let current = trimStyles([...cells]);
  for (let attempt = 0; attempt < MAX_FIXES; attempt++) {
    const tokens = renderTokens(current, dialect.markers);
    const fix = dialect.mismatch(current, tokens);
    if (!fix || 'literal' in fix) {
      return tokens.map((token) =>
        token.flag === undefined ? { text: token.text, cell: current[token.cell] } : { text: token.text },
      );
    }
    current = demote(current, fix.demote, fix.flag, sourceMarkers);
  }
  return current.map((cell) => ({ text: cell.text, cell }));
};

const spanDialect = (parse: (chars: readonly string[]) => Parsed, find = findMismatch): Dialect => ({
  markers: MARKER_OF_FLAG,
  mismatch: (cells, tokens) => find(cells, tokens, parse(tokens.map((token) => token.text))),
});

const xmppDialect = spanDialect(parseXmppSpans);

const slackDialect = spanDialect(parseSlackSpans);

export const persistentSlackDialect = spanDialect(parseSlackSpans, findPersistentMismatch);

const SLACK_MARKUP = /<[^<>]+>/g;

const isMarkupToken = (token: string): boolean => token.length > 1 && token.startsWith('<');
const isEmojiToken = (token: string): boolean => token.length > 1 && token.startsWith(':');

const plainSlackTokens = (escaped: string): string[] => {
  const text = decodeSlackEntities(escaped);
  const tokens: string[] = [];
  const pattern = new RegExp(SLACK_EMOJI_CODE.source, 'g');
  let cursor = 0;
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    if (slackEmoji(match[0]) === undefined) {
      pattern.lastIndex = match.index + 1;
      continue;
    }
    tokens.push(...Array.from(text.slice(cursor, match.index)), match[0]);
    cursor = match.index + match[0].length;
  }
  tokens.push(...Array.from(text.slice(cursor)));
  return tokens;
};

const tokenizeSlack = (text: string): string[] => {
  const tokens: string[] = [];
  let cursor = 0;
  for (const match of text.matchAll(SLACK_MARKUP)) {
    tokens.push(...plainSlackTokens(text.slice(cursor, match.index)), match[0]);
    cursor = match.index + match[0].length;
  }
  tokens.push(...plainSlackTokens(text.slice(cursor)));
  return tokens;
};

type MarkupRenderer = (markup: string, inCode: boolean) => RenderedMarkup;

const slackLiteral = (token: string, renderMarkup: MarkupRenderer): string =>
  isMarkupToken(token) ? renderMarkup(token.slice(1, -1), true).text : token;

const slackLineCells = (tokens: readonly string[], renderMarkup: MarkupRenderer): Cell[] => {
  const parsed = parseSlackSpans(tokens);
  const cells: Cell[] = [];
  tokens.forEach((token, index) => {
    if (parsed.directives[index]) {
      return;
    }
    const style = parsed.styles[index];
    const inCode = (style & CODE) !== 0;
    if (isMarkupToken(token)) {
      const rendered = renderMarkup(token.slice(1, -1), inCode);
      Array.from(rendered.text).forEach((text, at) => {
        cells.push(
          rendered.mention ? { text, style, mention: rendered.mention, mentionStart: at === 0 } : { text, style },
        );
      });
    } else if (isEmojiToken(token) && !inCode) {
      cells.push({ text: slackEmoji(token) as string, style });
    } else {
      cells.push(...Array.from(token).map((text) => ({ text, style })));
    }
  });
  return cells;
};

const findFences = (tokens: readonly string[]): Map<number, number> => {
  const isFence = (index: number) => tokens[index] === '`' && tokens[index + 1] === '`' && tokens[index + 2] === '`';
  const fences = new Map<number, number>();
  let opener = -1;
  for (let index = 0; index < tokens.length; index++) {
    if (!isFence(index)) {
      continue;
    }
    if (opener === -1) {
      opener = index;
    } else {
      fences.set(opener, index);
      opener = -1;
    }
    index += 2;
  }
  return fences;
};

const trimTrailingSpaces = (tokens: string[]): string[] => {
  let end = tokens.length;
  while (end > 0 && tokens[end - 1] !== '\n' && isWhitespace(tokens[end - 1])) {
    end--;
  }
  return tokens.slice(0, end);
};

const parseSlackBlocks = (text: string, renderMarkup: MarkupRenderer): Block[] => {
  const tokens = tokenizeSlack(text);
  const fences = findFences(tokens);
  const blocks: Block[] = [];
  let line: string[] = [];
  let quote = 0;
  let quoteRest = false;
  let lineStart = true;
  let afterFence = false;
  const flushLine = () => {
    if (line.length > 0 || !afterFence) {
      blocks.push({ quote, pre: false, cells: slackLineCells(line, renderMarkup) });
    }
    line = [];
  };
  let index = 0;
  while (index < tokens.length) {
    if (lineStart) {
      lineStart = false;
      afterFence = false;
      quote = quoteRest ? 1 : 0;
      if (!quoteRest && tokens[index] === '>') {
        quote = 1;
        quoteRest = tokens[index + 1] === '>' && tokens[index + 2] === '>';
        index += quoteRest ? 3 : 1;
        if (tokens[index] === ' ') {
          index++;
        }
      }
      continue;
    }
    const closer = fences.get(index);
    if (closer !== undefined) {
      line = trimTrailingSpaces(line);
      if (line.length > 0) {
        flushLine();
      }
      let content = tokens.slice(index + 3, closer);
      if (content[0] === '\n') {
        content = content.slice(1);
      }
      if (content.at(-1) === '\n') {
        content = content.slice(0, -1);
      }
      blocks.push({
        quote,
        pre: true,
        lines: content
          .map((token) => slackLiteral(token, renderMarkup))
          .join('')
          .split('\n'),
      });
      afterFence = true;
      index = closer + 3;
      while (index < tokens.length && tokens[index] !== '\n' && isWhitespace(tokens[index])) {
        index++;
      }
      continue;
    }
    if (tokens[index] === '\n') {
      flushLine();
      lineStart = true;
      index++;
      continue;
    }
    line.push(tokens[index]);
    index++;
  }
  if (!lineStart) {
    flushLine();
  }
  return blocks;
};

const quoted = (depth: number, content: string): string =>
  depth === 0 ? content : `${'>'.repeat(depth)}${content ? ' ' : ''}${content}`;

export const slackToXmppText = (
  text: string,
  renderMarkup: MarkupRenderer,
  xmpp: XmppText,
): { body: string; mentions: TextMention[] } => {
  const pieces: { text: string; mention?: string; mentionStart?: boolean }[] = [];
  parseSlackBlocks(text, renderMarkup).forEach((block, index) => {
    if (index > 0) {
      pieces.push({ text: '\n' });
    }
    if (block.pre) {
      pieces.push({ text: [FENCE, ...block.lines, FENCE].map((line) => quoted(block.quote, line)).join('\n') });
      return;
    }
    const rendered = renderLine(block.cells, xmpp.dialect, MARKER_OF_FLAG);
    if (block.quote > 0) {
      pieces.push({ text: quoted(block.quote, '') + (rendered.length > 0 ? ' ' : '') });
    }
    pieces.push(
      ...rendered.map(({ text, cell }) => ({ text, mention: cell?.mention, mentionStart: cell?.mentionStart })),
    );
  });
  let body = '';
  let position = 0;
  const mentions: TextMention[] = [];
  for (const piece of pieces) {
    const length = codePointLength(piece.text);
    if (piece.mention) {
      const last = mentions.at(-1);
      if (piece.mentionStart || !last || last.end !== position || last.id !== piece.mention) {
        mentions.push({ begin: position, end: position + length, id: piece.mention });
      } else {
        last.end += length;
      }
    }
    body += piece.text;
    position += length;
  }
  return { body, mentions };
};

const splitSourceLines = (chars: readonly string[]): SourceLine[] => {
  const lines: SourceLine[] = [];
  let start = 0;
  for (let index = 0; index <= chars.length; index++) {
    if (index === chars.length || chars[index] === '\n') {
      lines.push({ chars: chars.slice(start, index), offset: start });
      start = index + 1;
    }
  }
  return lines;
};

const unquote = ({ chars, offset }: SourceLine): SourceLine =>
  isWhitespace(chars[1])
    ? { chars: chars.slice(2), offset: offset + 2 }
    : { chars: chars.slice(1), offset: offset + 1 };

const parseXmppBlocks = (lines: readonly SourceLine[], quote: number): Block[] => {
  const blocks: Block[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (line.chars[0] === '>') {
      let end = index;
      while (end < lines.length && lines[end].chars[0] === '>') {
        end++;
      }
      blocks.push(...parseXmppBlocks(lines.slice(index, end).map(unquote), quote + 1));
      index = end;
      continue;
    }
    if (line.chars.slice(0, 3).join('') === FENCE) {
      let end = index + 1;
      while (end < lines.length && lines[end].chars.join('') !== FENCE) {
        end++;
      }
      blocks.push({ quote, pre: true, lines: lines.slice(index + 1, end).map((content) => content.chars.join('')) });
      index = end + 1;
      continue;
    }
    const parsed = parseXmppSpans(line.chars);
    const cells = line.chars.flatMap((text, at) =>
      parsed.directives[at] ? [] : [{ text, style: parsed.styles[at], source: line.offset + at }],
    );
    blocks.push({ quote, pre: false, cells });
    index++;
  }
  return blocks;
};

const withMentions = (cells: readonly Cell[], mentions: readonly TextMention[]): Cell[] => {
  const byBegin = new Map(mentions.map((mention) => [mention.begin, mention]));
  const result: Cell[] = [];
  let index = 0;
  while (index < cells.length) {
    const cell = cells[index];
    const mention = cell.source === undefined ? undefined : byBegin.get(cell.source);
    const covered = mention ? cells.slice(index, index + mention.end - mention.begin) : [];
    const plain =
      mention !== undefined &&
      covered.length === mention.end - mention.begin &&
      covered.every((each, at) => each.source === mention.begin + at && !(each.style & CODE));
    if (mention && plain) {
      result.push({ text: `<${mention.id}>`, style: cell.style, mention: mention.id });
      index += covered.length;
      continue;
    }
    result.push(cell);
    index++;
  }
  return result;
};

const slackText = ({ text, cell }: Rendered): string =>
  !cell || cell.mention || cell.raw ? text : escapeForSlack(text);

const slackQuoted = (depth: number, content: string): string => {
  if (depth === 0) {
    return content;
  }
  const prefix = `>${' &gt;'.repeat(depth - 1)}`;
  return content ? `${prefix} ${content}` : prefix;
};

export const stylingText: XmppText = {
  dialect: xmppDialect,
  slack: slackDialect,
  parseBlocks: (lines) => parseXmppBlocks(lines, 0),
};

export const xmppToSlackMrkdwn = (body: string, mentions: readonly TextMention[], xmpp: XmppText): string =>
  xmpp
    .parseBlocks(splitSourceLines(Array.from(body)))
    .map((block) => {
      if (block.pre) {
        return [FENCE, ...block.lines.map((line) => escapeForSlack(line)), FENCE]
          .map((line) => slackQuoted(block.quote, line))
          .join('\n');
      }
      const rendered = renderLine(withMentions(block.cells, mentions), xmpp.slack, xmpp.dialect.markers);
      return slackQuoted(block.quote, rendered.map(slackText).join(''));
    })
    .join('\n');
