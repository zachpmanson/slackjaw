export const SLACK_TEXT_LIMIT = 40_000;
export const DEFAULT_MESSAGE_LENGTH = 4_000;
export const MIN_MESSAGE_LENGTH = 100;

const FENCE = '```';
const OPEN_FENCE = `${FENCE}\n`;
const CLOSE_FENCE = `\n${FENCE}`;
const UNBREAKABLE = /```|<[^<>\n]*>|https?:\/\/[^\s<>]+|:[a-z0-9_+'-]+:(?::skin-tone-[2-6]:)?|&(?:amp|lt|gt);/g;

type Cut = { end: number; resume: number };

const isInsideCode = (text: string): boolean => (text.split(FENCE).length - 1) % 2 === 1;

const isHighSurrogate = (code: number): boolean => code >= 0xd800 && code <= 0xdbff;

const cutAtLimit = (text: string, budget: number, floor: number): number => {
  const unbreakable = [...text.matchAll(UNBREAKABLE)].find(
    ({ index, 0: match }) => index < budget && budget < index + match.length,
  );
  if (unbreakable) {
    return unbreakable.index > floor ? unbreakable.index : unbreakable.index + unbreakable[0].length;
  }
  return isHighSurrogate(text.charCodeAt(budget - 1)) ? budget - 1 : budget;
};

const cutFor = (text: string, budget: number): Cut => {
  const floor = text.startsWith(OPEN_FENCE) ? OPEN_FENCE.length : 0;
  const paragraph = text.lastIndexOf('\n\n', budget - 1);
  if (paragraph > Math.max(floor, budget / 2)) {
    return { end: paragraph, resume: paragraph + 2 };
  }
  const line = text.lastIndexOf('\n', budget);
  if (line > floor) {
    return { end: line, resume: line + 1 };
  }
  const end = cutAtLimit(text, budget, floor);
  return { end, resume: end };
};

const afterClosingFence = (text: string): string | undefined =>
  text.startsWith(FENCE) ? text.slice(FENCE.length).replace(/^\n/, '') : undefined;

export const splitSlackText = (text: string, limit: number = DEFAULT_MESSAGE_LENGTH): string[] => {
  const parts: string[] = [];
  let rest = text;
  while (rest.length > limit) {
    const { end, resume } = cutFor(rest, limit - CLOSE_FENCE.length);
    const head = rest.slice(0, end);
    const tail = rest.slice(resume);
    if (isInsideCode(head)) {
      parts.push(head + CLOSE_FENCE);
      rest = afterClosingFence(tail) ?? OPEN_FENCE + tail;
    } else {
      parts.push(head);
      rest = tail;
    }
  }
  parts.push(rest);
  return parts.filter((part) => part.trim().length > 0);
};
