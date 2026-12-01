import { createHash } from 'node:crypto';
import type { BridgeLogger } from './bridges.js';
import type { SlackSender } from './puppets.js';
import { puppetNick } from './puppets.js';
import type { VcardPhoto, VcardProfile } from './vcard-stanzas.js';

export type Avatar = VcardPhoto & { hash: string };

export type ImageFetcher = (url: string) => Promise<VcardPhoto>;

const FETCH_TIMEOUT_MS = 5_000;
const MAX_IMAGE_BYTES = 512 * 1024;

export const photoHash = (data: Buffer): string => createHash('sha1').update(data).digest('hex');

export const slackAvatarUrl = (profile?: {
  image_192?: string;
  image_512?: string;
  image_72?: string;
}): string | undefined => profile?.image_192 || profile?.image_512 || profile?.image_72 || undefined;

const readCapped = async (body: ReadableStream<Uint8Array>, limit: number): Promise<Buffer> => {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of body) {
    size += chunk.byteLength;
    if (size > limit) {
      throw new Error(`Image is larger than ${limit} bytes`);
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
};

export const fetchImage: ImageFetcher = async (url) => {
  if (!url.startsWith('https://')) {
    throw new Error(`Refusing to fetch image over plain HTTP: ${url}`);
  }
  const response = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!response.ok || !response.body) {
    throw new Error(`Image fetch failed with HTTP ${response.status}: ${url}`);
  }
  const type = response.headers.get('content-type')?.split(';')[0].trim() ?? '';
  if (!type.startsWith('image/')) {
    await response.body.cancel();
    throw new Error(`Expected an image but got ${type || 'no content type'}: ${url}`);
  }
  if (Number(response.headers.get('content-length') ?? 0) > MAX_IMAGE_BYTES) {
    await response.body.cancel();
    throw new Error(`Image is larger than ${MAX_IMAGE_BYTES} bytes: ${url}`);
  }
  return { type, data: await readCapped(response.body, MAX_IMAGE_BYTES) };
};

export class Avatars {
  private readonly byUrl = new Map<string, Promise<Avatar | undefined>>();

  constructor(
    private readonly fetcher: ImageFetcher,
    private readonly logger: BridgeLogger,
  ) {}

  of(sender: SlackSender): Promise<Avatar | undefined> {
    const url = sender.avatarUrl;
    if (!url) {
      return Promise.resolve(undefined);
    }
    const known = this.byUrl.get(url);
    if (known) {
      return known;
    }
    const loading = this.fetcher(url).then(
      (photo) => ({ ...photo, hash: photoHash(photo.data) }),
      (error) => {
        this.byUrl.delete(url);
        this.logger.warn(`Unable to fetch Slack avatar for ${sender.userId}`, error);
        return undefined;
      },
    );
    this.byUrl.set(url, loading);
    return loading;
  }
}

export type PuppetDirectory = {
  slackUserFor: (jid: string) => string | undefined;
  slackBotFor?: (jid: string) => SlackSender | undefined;
  findSender: (userId: string) => Promise<SlackSender>;
  avatars: Pick<Avatars, 'of'>;
};

const senderBehind = async (
  jid: string,
  { slackUserFor, slackBotFor, findSender }: PuppetDirectory,
): Promise<SlackSender | undefined> => {
  const bot = slackBotFor?.(jid);
  if (bot) {
    return bot;
  }
  const userId = slackUserFor(jid);
  return userId ? findSender(userId) : undefined;
};

export const puppetProfile = async (jid: string, directory: PuppetDirectory): Promise<VcardProfile | undefined> => {
  const sender = await senderBehind(jid, directory);
  if (!sender) {
    return undefined;
  }
  const avatar = await directory.avatars.of(sender);
  return { nick: puppetNick(sender), photo: avatar && { type: avatar.type, data: avatar.data } };
};
