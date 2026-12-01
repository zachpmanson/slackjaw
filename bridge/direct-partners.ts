import { readFile } from 'node:fs/promises';
import type { BridgeLogger } from './bridges.js';
import { createStateWriter } from './state-store.js';

export type DirectPartnersState = {
  version: 1;
  partners: Record<string, string>;
};

export type DirectPartnersWriter = (state: DirectPartnersState) => Promise<void>;

const emptyPartners = (): DirectPartnersState => ({ version: 1, partners: {} });

export const parsePartners = (text: string): DirectPartnersState => {
  const parsed = JSON.parse(text) as Partial<DirectPartnersState>;
  if (parsed.version !== 1 || typeof parsed.partners !== 'object' || parsed.partners === null) {
    throw new Error('Direct message state file has an unknown format');
  }
  const partners = Object.entries(parsed.partners).filter(([, jid]) => typeof jid === 'string');
  return { version: 1, partners: Object.fromEntries(partners) };
};

export class DirectPartners {
  constructor(
    private readonly state: DirectPartnersState,
    private readonly write: DirectPartnersWriter,
  ) {}

  static async load(path: string, logger: BridgeLogger): Promise<DirectPartners> {
    const write = createStateWriter<DirectPartnersState>(path);
    try {
      return new DirectPartners(parsePartners(await readFile(path, 'utf8')), write);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        logger.warn(`Unable to read ${path}; Slack people's XMPP partners start over`, error);
      }
      return new DirectPartners(emptyPartners(), write);
    }
  }

  partnerOf(userId: string): string | undefined {
    return this.state.partners[userId];
  }

  async remember(userId: string, jid: string): Promise<void> {
    if (this.state.partners[userId] === jid) {
      return;
    }
    this.state.partners[userId] = jid;
    await this.write(this.state);
  }
}
