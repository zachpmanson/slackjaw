import type { Element } from '@xmpp/xml';
import type { Fetcher } from './downloads.js';
import {
  discoInfoRequest,
  discoItemsRequest,
  offersHttpUpload,
  readDiscoItems,
  readSlot,
  slotRequest,
} from './file-stanzas.js';

export type IqRequest = (iq: Element) => Promise<Element>;

export type UploadServiceLocation = { service: string } | { discoverOn: string };

export type UploadedFile = {
  filename: string;
  contentType: string;
  data: Buffer;
};

const PUT_TIMEOUT_MS = 60_000;

export class HttpUpload {
  private service?: Promise<string>;

  constructor(
    private readonly request: IqRequest,
    private readonly bridgeJid: string,
    private readonly location: UploadServiceLocation,
    private readonly fetcher: Fetcher = fetch,
  ) {}

  async upload(from: string, file: UploadedFile): Promise<string> {
    const service = await this.findService();
    const slot = readSlot(
      await this.request(
        slotRequest(from, service, {
          filename: file.filename,
          size: file.data.byteLength,
          contentType: file.contentType,
        }),
      ),
    );
    const response = await this.fetcher(slot.putUrl, {
      method: 'PUT',
      body: new Uint8Array(file.data),
      headers: { ...slot.putHeaders, 'content-type': file.contentType },
      signal: AbortSignal.timeout(PUT_TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new Error(`Upload of ${file.filename} failed with HTTP ${response.status}`);
    }
    return slot.getUrl;
  }

  private findService(): Promise<string> {
    if ('service' in this.location) {
      return Promise.resolve(this.location.service);
    }
    if (!this.service) {
      this.service = this.discover(this.location.discoverOn).catch((error) => {
        this.service = undefined;
        throw error;
      });
    }
    return this.service;
  }

  private async discover(domain: string): Promise<string> {
    const items = readDiscoItems(await this.request(discoItemsRequest(this.bridgeJid, domain)));
    for (const jid of [domain, ...items]) {
      const info = await this.request(discoInfoRequest(this.bridgeJid, jid)).catch(() => undefined);
      if (info && offersHttpUpload(info)) {
        return jid;
      }
    }
    throw new Error(`No XEP-0363 upload service on ${domain}`);
  }
}
