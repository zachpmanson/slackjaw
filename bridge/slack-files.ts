import type { Element } from '@xmpp/xml';
import type { BridgeLogger } from './bridges.js';
import { type Download, downloadCapped, type Fetcher, formatBytes } from './downloads.js';
import type { UploadedFile } from './http-upload.js';
import type { Puppets, SlackSender } from './puppets.js';

export type SlackFile = {
  id: string;
  name?: string;
  title?: string;
  size?: number;
  mimetype?: string;
  mode?: string;
  file_access?: string;
  url_private?: string;
  url_private_download?: string;
};

export type SlackFileSharing = {
  maxBytes: number;
  download: (file: SlackFile) => Promise<Download>;
  upload: (from: string, file: UploadedFile) => Promise<string>;
};

export type FilePuppets = Pick<Puppets, 'jidFor' | 'speak' | 'shareFile'>;

const DOWNLOAD_TIMEOUT_MS = 60_000;

export const slackFileName = (file: SlackFile): string => file.name || file.title || file.id;

const describe = (file: SlackFile, size: number | undefined, problem: string): string =>
  `${slackFileName(file)} (${size ? `${formatBytes(size)}, ` : ''}${problem})`;

export const downloadSlackFile =
  (token: string, maxBytes: number, fetcher: Fetcher = fetch) =>
  async (file: SlackFile): Promise<Download> => {
    const url = file.url_private_download || file.url_private;
    if (!url) {
      throw new Error(`Slack file ${file.id} has no download URL`);
    }
    const download = await downloadCapped(url, {
      maxBytes,
      timeoutMs: DOWNLOAD_TIMEOUT_MS,
      headers: { Authorization: `Bearer ${token}` },
      fetcher,
    });
    if (download.kind === 'file' && download.type === 'text/html' && file.mimetype !== 'text/html') {
      throw new Error(`Slack sent a web page instead of file ${file.id}; does the app have the files:read scope?`);
    }
    return download;
  };

const shareOne = async (
  room: string,
  sender: SlackSender,
  file: SlackFile,
  puppets: FilePuppets,
  sharing: SlackFileSharing,
  extra: Element[],
  caption: string | undefined,
): Promise<string | undefined> => {
  if (file.size && file.size > sharing.maxBytes) {
    return puppets.speak(room, sender, describe(file, file.size, 'too large to bridge'), [], extra);
  }
  const download = await sharing.download(file);
  if (download.kind === 'too-large') {
    return puppets.speak(room, sender, describe(file, download.size ?? file.size, 'too large to bridge'), [], extra);
  }
  const url = await sharing.upload(puppets.jidFor(sender), {
    filename: slackFileName(file),
    contentType: file.mimetype || download.type || 'application/octet-stream',
    data: download.data,
  });
  return puppets.shareFile(room, sender, url, extra, caption);
};

export const shareSlackFiles = async (
  room: string,
  sender: SlackSender,
  files: SlackFile[],
  puppets: FilePuppets,
  sharing: SlackFileSharing,
  logger: BridgeLogger,
  extra: Element[] = [],
  caption?: string,
): Promise<string | undefined> => {
  let firstStanzaId: string | undefined;
  for (const file of files) {
    if (file.mode === 'tombstone') {
      continue;
    }
    let stanzaId: string | undefined;
    try {
      stanzaId = await shareOne(room, sender, file, puppets, sharing, extra, caption);
    } catch (error) {
      logger.warn(`Unable to bridge Slack file ${file.id} to ${room}`, error);
      stanzaId = await puppets.speak(room, sender, describe(file, file.size, 'could not be bridged'), [], extra);
    }
    firstStanzaId ??= stanzaId;
  }
  return firstStanzaId;
};
