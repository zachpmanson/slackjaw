import type { BridgeLogger } from './bridges.js';
import { downloadCapped, type Fetcher } from './downloads.js';
import type { FileShares } from './file-shares.js';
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
  shares?: Pick<FileShares, 'waitFor'>;
  unlistedHosts?: Set<string>;
};

export type XmppFileDestination = {
  channel: string;
  threadTs?: string;
};

export type SharedFile = {
  fileId: string;
  postedTs: () => Promise<string | undefined>;
};

export type XmppFileMessage = Pick<RoomMessage, 'nick' | 'body' | 'oobUrl' | 'oobDesc'>;

const TRANSFER_TIMEOUT_MS = 60_000;
const SHARE_WAITS_MS = [500, 1000, 2000, 4000, 8000, 15_000];

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export const shareTsIn = (file: SharedSlackFile | undefined, channel: string): string | undefined =>
  [...(file?.shares?.public?.[channel] ?? []), ...(file?.shares?.private?.[channel] ?? [])].find((share) => share.ts)
    ?.ts;

export const waitForShareTs = async (
  files: Pick<SlackFileUploads, 'info'>,
  fileId: string,
  channel: string,
  waitsMs: readonly number[] = SHARE_WAITS_MS,
  found: () => boolean = () => false,
): Promise<string | undefined> => {
  for (const waitMs of waitsMs) {
    await wait(waitMs);
    if (found()) {
      return undefined;
    }
    const info = await files.info({ file: fileId }).catch(() => undefined);
    const ts = shareTsIn(info?.file, channel);
    if (ts) {
      return ts;
    }
  }
  return undefined;
};

const firstFound = (lookups: Promise<string | undefined>[]): Promise<string | undefined> =>
  new Promise((resolve) => {
    let pending = lookups.length;
    const settle = (ts: string | undefined) => {
      pending -= 1;
      if (ts) {
        resolve(ts);
      } else if (pending === 0) {
        resolve(undefined);
      }
    };
    for (const lookup of lookups) {
      lookup.then(settle, () => settle(undefined));
    }
  });

const postedTsOf = (
  fileId: string,
  channel: string,
  { files, shares, shareWaitsMs = SHARE_WAITS_MS }: Pick<XmppFileRelay, 'files' | 'shares' | 'shareWaitsMs'>,
): Promise<string | undefined> => {
  let found = false;
  const timeoutMs = shareWaitsMs.reduce((total, waitMs) => total + waitMs, 0);
  return firstFound([
    ...(shares ? [shares.waitFor(fileId, channel, timeoutMs)] : []),
    waitForShareTs(files, fileId, channel, shareWaitsMs, () => found),
  ]).then((ts) => {
    found = true;
    return ts;
  });
};

const linkOn = (candidate: string, urlHosts: ReadonlySet<string>): string | undefined => {
  try {
    const url = new URL(candidate);
    return url.protocol === 'https:' && urlHosts.has(url.hostname.toLowerCase()) ? candidate : undefined;
  } catch {
    return undefined;
  }
};

const hostOf = (candidate: string): string | undefined => {
  try {
    return new URL(candidate).hostname.toLowerCase() || undefined;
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

export const fileCaption = (message: Pick<RoomMessage, 'body' | 'oobDesc'>, url: string | undefined): string =>
  message.oobDesc?.trim() || (url ? message.body.replace(url, '') : message.body).trim();

export const fileComment = (nick: string, caption: string): string =>
  caption ? `${escapeForSlack(nick)}: ${caption}` : `File from ${escapeForSlack(nick)}`;

export const uploadToSlack = async (
  url: string,
  destination: XmppFileDestination,
  comment: string,
  relay: Pick<XmppFileRelay, 'files' | 'maxBytes' | 'fetcher' | 'shareWaitsMs' | 'shares'>,
): Promise<SharedFile | undefined> => {
  const { files, maxBytes, fetcher = fetch } = relay;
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
  let posted: Promise<string | undefined> | undefined;
  return {
    fileId: file_id,
    postedTs: () => {
      posted ??= sharedAt ? Promise.resolve(sharedAt) : postedTsOf(file_id, destination.channel, relay);
      return posted;
    },
  };
};

const noteUnlistedHost = (oobUrl: string | undefined, relay: XmppFileRelay) => {
  const host = oobUrl && hostOf(oobUrl);
  if (!host || relay.urlHosts.has(host) || relay.unlistedHosts?.has(host)) {
    return;
  }
  relay.unlistedHosts?.add(host);
  relay.logger.info(`Posting XMPP file links on ${host} to Slack as links: ${host} is not in XMPP_FILE_URL_HOSTS`);
};

export const relayXmppFile = async (
  message: XmppFileMessage,
  destination: XmppFileDestination,
  relay: XmppFileRelay,
): Promise<SharedFile | undefined> => {
  const url = fileLinkIn(message, relay.urlHosts);
  if (!url) {
    noteUnlistedHost(message.oobUrl, relay);
    return undefined;
  }
  const caption = fileCaption(message, url);
  const comment = fileComment(message.nick, caption && (relay.formatCaption?.(caption) ?? escapeForSlack(caption)));
  try {
    return await uploadToSlack(url, destination, relay.labelComment?.(comment) ?? comment, relay);
  } catch (error) {
    relay.logger.warn(`Unable to bridge the XMPP file ${url} to Slack`, error);
    return undefined;
  }
};
