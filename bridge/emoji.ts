import { createRequire } from 'node:module';
import { emojiToName, nameToEmoji } from 'gemoji';

export const SLACK_EMOJI_CODE = /:([a-z0-9_+'-]+):(?::skin-tone-([2-6]):)?/g;

const SKIN_TONES = ['\u{1F3FB}', '\u{1F3FC}', '\u{1F3FD}', '\u{1F3FE}', '\u{1F3FF}'];
const SKIN_TONE_CODES = ['1F3FB', '1F3FC', '1F3FD', '1F3FE', '1F3FF'];
const VARIATION_SELECTOR = '️';

type SlackEmojiData = {
  unified: string;
  non_qualified: string | null;
  short_name: string;
  short_names: string[];
  skin_variations?: Record<string, { unified: string }>;
};

const slackEmojiData = createRequire(import.meta.url)('emoji-datasource') as SlackEmojiData[];

const fromCodePoints = (unified: string): string =>
  String.fromCodePoint(...unified.split('-').map((code) => Number.parseInt(code, 16)));

const slackEmojiByName = new Map(
  slackEmojiData.flatMap((emoji) => emoji.short_names.map((name) => [name, emoji] as const)),
);

const slackNameByEmoji = new Map(
  slackEmojiData.flatMap((emoji) =>
    [emoji.unified, emoji.non_qualified]
      .filter((unified): unified is string => !!unified)
      .map((unified) => [fromCodePoints(unified), emoji.short_name] as const),
  ),
);

const gemojiNamed = (name: string): string | undefined => {
  for (const candidate of [name, name.replaceAll('-', '_')]) {
    if (Object.hasOwn(nameToEmoji, candidate)) {
      return nameToEmoji[candidate];
    }
  }
  return undefined;
};

const emojiNamed = (name: string): string | undefined => {
  const slack = slackEmojiByName.get(name);
  return slack ? fromCodePoints(slack.unified) : gemojiNamed(name);
};

const emojiNamedWithSkinTone = (name: string, tone: number): string | undefined => {
  const toned = slackEmojiByName.get(name)?.skin_variations?.[SKIN_TONE_CODES[tone - 2]];
  if (toned) {
    return fromCodePoints(toned.unified);
  }
  const emoji = emojiNamed(name);
  return emoji && emoji.replace(VARIATION_SELECTOR, '') + SKIN_TONES[tone - 2];
};

export const slackEmoji = (shortcode: string): string | undefined => {
  const match = new RegExp(`^${SLACK_EMOJI_CODE.source}$`).exec(shortcode);
  if (!match) {
    return undefined;
  }
  const [, name, tone] = match;
  return tone ? emojiNamedWithSkinTone(name, Number(tone)) : emojiNamed(name);
};

export const slackEmojiName = (emoji: string): string | undefined =>
  slackNameByEmoji.get(emoji) ?? (Object.hasOwn(emojiToName, emoji) ? emojiToName[emoji] : undefined);
