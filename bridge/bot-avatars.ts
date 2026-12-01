import type { Download } from './downloads.js';
import { formatBytes } from './downloads.js';
import type { SlackFile } from './slack-files.js';
import type { VcardPhoto } from './vcard-stanzas.js';

export const MAX_BOT_AVATAR_BYTES = 512 * 1024;

export const BOT_AVATAR_FILETYPES = ['png', 'jpg', 'jpeg', 'gif', 'webp'];

const startsWith = (data: Buffer, bytes: number[], offset = 0): boolean =>
  data.length >= offset + bytes.length && bytes.every((byte, index) => data[offset + index] === byte);

const ascii = (text: string): number[] => [...text].map((character) => character.charCodeAt(0));

export const imageTypeOf = (data: Buffer): string | undefined => {
  if (startsWith(data, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (startsWith(data, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (startsWith(data, ascii('GIF87a')) || startsWith(data, ascii('GIF89a'))) return 'image/gif';
  if (startsWith(data, ascii('RIFF')) && startsWith(data, ascii('WEBP'), 8)) return 'image/webp';
  return undefined;
};

const tooLarge = (size: number | undefined) =>
  `The avatar is ${size ? `${formatBytes(size)}, ` : ''}larger than ${formatBytes(MAX_BOT_AVATAR_BYTES)}.`;

export const avatarFileProblem = (file: SlackFile & { filetype?: string }): string | undefined => {
  if (file.size !== undefined && file.size > MAX_BOT_AVATAR_BYTES) return tooLarge(file.size);
  if (file.filetype && !BOT_AVATAR_FILETYPES.includes(file.filetype.toLowerCase())) {
    return 'The avatar must be a PNG, JPEG, GIF or WebP image.';
  }
  return undefined;
};

export const readBotAvatar = (download: Download): VcardPhoto => {
  if (download.kind === 'too-large') throw new Error(tooLarge(download.size));
  const type = imageTypeOf(download.data);
  if (!type) throw new Error('The avatar is not a PNG, JPEG, GIF or WebP image.');
  return { type, data: download.data };
};
