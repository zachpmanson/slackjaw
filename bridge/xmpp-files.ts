import type { BridgeLogger } from './bridges.js';
import { downloadCapped, type Fetcher } from './downloads.js';
import { escapeForSlack, type RoomMessage } from './relay.js';

type SlackFileShare = { ts?: string };

type SharedSlackFile = {
  id?: string;
  shares?: {
    public?: Record<string, SlackFileShare[]>;
    private?: Record<string, SlackFileShare[]>;
  };
};

export type SlackFileUploads = {
  getUploadURLExternal(args: { filename: string; length: number }): Promise<{ upload_url?: string; file_id?: string }>;
  completeUploadExternal(args: {
    files: [{ id: string; title?: string }];
    channel_id: string;
    thread_ts?: string;
    initial_comment?: string;
  }): Promise<{ files?: SharedSlackFile[] }>;
  info(args: { file: string }): Promise<{ file?: SharedSlackFile }>;
};

export type XmppFileRelay = {
  files: SlackFileUploads;
  urlHosts: ReadonlySet<string>;
  maxBytes: number;
  logger: BridgeLogger;
  formatCaption?: (caption: string) => string;
  labelComment?: (comment: string) => string;
  fetcher?: Fetcher;
  shareWaitsMs?: readonly number[];
};

export type XmppFileDestination = {
  channel: string;
  threadTs?: string;
};

export type SharedFile = {
  postedTs: () => Promise<string | undefined>;
};

const TRANSFER_TIMEOUT_MS = 60_000;
const SHARE_WAITS_MS = [500, 1000, 2000, 4000];

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export const shareTsIn = (file: SharedSlackFile | undefined, channel: string): string | undefined =>
  [...(file?.shares?.public?.[channel] ?? []), ...(file?.shares?.private?.[channel] ?? [])].find((share) => share.ts)
    ?.ts;

export const waitForShareTs = async (
  files: Pick<SlackFileUploads, 'info'>,
  fileId: string,
  channel: string,
  waitsMs: readonly number[] = SHARE_WAITS_MS,
): Promise<string | undefined> => {
  for (const waitMs of waitsMs) {
    await wait(waitMs);
    const ts = shareTsIn((await files.info({ file: fileId })).file, channel);
    if (ts) {
      return ts;
    }
  }
  return undefined;
};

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
  {
    files,
    maxBytes,
    fetcher = fetch,
    shareWaitsMs,
  }: Pick<XmppFileRelay, 'files' | 'maxBytes' | 'fetcher' | 'shareWaitsMs'>,
): Promise<SharedFile | undefined> => {
  const download = await downloadCapped(url, { maxBytes, timeoutMs: TRANSFER_TIMEOUT_MS, fetcher });
  if (download.kind === 'too-large') {
    return undefined;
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
  const completed = await files.completeUploadExternal({
    files: [{ id: file_id, title: filename }],
    channel_id: destination.channel,
    ...(destination.threadTs ? { thread_ts: destination.threadTs } : {}),
    initial_comment: comment,
  });
  const sharedAt = shareTsIn(
    completed.files?.find((file) => file.id === file_id),
    destination.channel,
  );
  return {
    postedTs: async () => sharedAt ?? waitForShareTs(files, file_id, destination.channel, shareWaitsMs),
  };
};

export const relayXmppFile = async (
  message: Pick<RoomMessage, 'nick' | 'body' | 'oobUrl'>,
  destination: XmppFileDestination,
  relay: XmppFileRelay,
): Promise<SharedFile | undefined> => {
  const url = fileLinkIn(message, relay.urlHosts);
  if (!url) {
    return undefined;
  }
  const caption = message.body.replace(url, '').trim();
  const comment = fileComment(message.nick, caption && (relay.formatCaption?.(caption) ?? escapeForSlack(caption)));
  try {
    return await uploadToSlack(url, destination, relay.labelComment?.(comment) ?? comment, relay);
  } catch (error) {
    relay.logger.warn(`Unable to bridge the XMPP file ${url} to Slack`, error);
    return undefined;
  }
};
