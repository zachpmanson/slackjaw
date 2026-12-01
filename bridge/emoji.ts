import { nameToEmoji } from 'gemoji';

export const SLACK_EMOJI_CODE = /:([a-z0-9_+'-]+):(?::skin-tone-([2-6]):)?/g;

const SKIN_TONES = ['\u{1F3FB}', '\u{1F3FC}', '\u{1F3FD}', '\u{1F3FE}', '\u{1F3FF}'];
const VARIATION_SELECTOR = '️';

const emojiNamed = (name: string): string | undefined => {
  for (const candidate of [name, name.replaceAll('-', '_')]) {
    if (Object.hasOwn(nameToEmoji, candidate)) {
      return nameToEmoji[candidate];
    }
  }
  return undefined;
};

export const slackEmoji = (shortcode: string): string | undefined => {
  const match = new RegExp(`^${SLACK_EMOJI_CODE.source}$`).exec(shortcode);
  if (!match) {
    return undefined;
  }
  const [, name, tone] = match;
  const emoji = emojiNamed(name);
  if (!emoji || !tone) {
    return emoji;
  }
  return emoji.replace(VARIATION_SELECTOR, '') + SKIN_TONES[Number(tone) - 2];
};
