import type { BridgeLogger } from './bridges.js';
import { downloadCapped, type Fetcher } from './downloads.js';
import { escapeForSlack, type RoomMessage } from './relay.js';

export type SlackFileUploads = {
  getUploadURLExternal(args: { filename: string; length: number }): Promise<{ upload_url?: string; file_id?: string }>;
  completeUploadExternal(args: {
    files: [{ id: string; title?: string }];
    channel_id: string;
    thread_ts?: string;
    initial_comment?: string;
  }): Promise<unknown>;
};

export type XmppFileRelay = {
  files: SlackFileUploads;
  urlHosts: ReadonlySet<string>;
  maxBytes: number;
  logger: BridgeLogger;
  formatCaption?: (caption: string) => string;
  fetcher?: Fetcher;
};

export type XmppFileDestination = {
  channel: string;
  threadTs?: string;
};

const TRANSFER_TIMEOUT_MS = 60_000;

const linkOn = (candidate: string, urlHosts: ReadonlySet<string>): string | undefined => {
  try {
    const url = new URL(candidate);
    return url.protocol === 'https:' && urlHosts.has(url.hostname.toLowerCase()) ? candidate : undefined;
  } catch {
    return undefined;
  }
};

export const fileLinkIn = (message: Pick<RoomMessage, 'body' | 'oobUrl'>, urlHosts: ReadonlySet<string>) => {
  const candidate = message.oobUrl ?? message.body.trim();
  if (/\s/.test(candidate)) {
    return undefined;
  }
  return linkOn(candidate, urlHosts);
};

export const fileNameFromUrl = (url: string): string => {
  const last = new URL(url).pathname.split('/').filter(Boolean).at(-1) ?? '';
  try {
    return decodeURIComponent(last) || 'file';
  } catch {
    return last || 'file';
  }
};

export const fileComment = (nick: string, caption: string): string =>
  caption ? `${escapeForSlack(nick)}: ${caption}` : `File from ${escapeForSlack(nick)}`;

export const uploadToSlack = async (
  url: string,
  destination: XmppFileDestination,
  comment: string,
  { files, maxBytes, fetcher = fetch }: Pick<XmppFileRelay, 'files' | 'maxBytes' | 'fetcher'>,
): Promise<boolean> => {
  const download = await downloadCapped(url, { maxBytes, timeoutMs: TRANSFER_TIMEOUT_MS, fetcher });
  if (download.kind === 'too-large') {
    return false;
  }
  const filename = fileNameFromUrl(url);
  const { upload_url, file_id } = await files.getUploadURLExternal({ filename, length: download.data.byteLength });
  if (!upload_url || !file_id) {
    throw new Error(`Slack gave no upload URL for ${filename}`);
  }
  const response = await fetcher(upload_url, {
    method: 'POST',
    body: new Uint8Array(download.data),
    signal: AbortSignal.timeout(TRANSFER_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`Slack refused the upload of ${filename} with HTTP ${response.status}`);
  }
  await files.completeUploadExternal({
    files: [{ id: file_id, title: filename }],
    channel_id: destination.channel,
    ...(destination.threadTs ? { thread_ts: destination.threadTs } : {}),
    initial_comment: comment,
  });
  return true;
};

export const relayXmppFile = async (
  message: Pick<RoomMessage, 'nick' | 'body' | 'oobUrl'>,
  destination: XmppFileDestination,
  relay: XmppFileRelay,
): Promise<boolean> => {
  const url = fileLinkIn(message, relay.urlHosts);
  if (!url) {
    return false;
  }
  const caption = message.body.replace(url, '').trim();
  const comment = fileComment(message.nick, caption && (relay.formatCaption?.(caption) ?? escapeForSlack(caption)));
  try {
    return await uploadToSlack(url, destination, comment, relay);
  } catch (error) {
    relay.logger.warn(`Unable to bridge the XMPP file ${url} to Slack`, error);
    return false;
  }
};
