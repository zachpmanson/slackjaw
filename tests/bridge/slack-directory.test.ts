import assert from 'node:assert';
import { describe, it } from 'node:test';
import type { App } from '@slack/bolt';
import { slackDirectory } from '../../bridge/slack-directory.js';

const clientListing = (channels: Record<string, unknown>[]) =>
  ({
    paginate: async function* () {
      yield { channels };
    },
  }) as unknown as App['client'];

describe('slackDirectory', () => {
  it('treats a member channel with no is_private field as unknown, not public', async () => {
    const directory = slackDirectory(
      clientListing([
        { id: 'C1', name: 'open', is_private: false },
        { id: 'G1', name: 'secret', is_private: true },
        { id: 'X1', name: 'unknown' },
      ]),
    );
    const visibility = Object.fromEntries((await directory.listMemberChannels()).map((c) => [c.id, c.isPrivate]));
    assert.deepEqual(visibility, { C1: false, G1: true, X1: undefined });
  });

  it('treats channels from the public-only listing as public when the field is missing', async () => {
    const directory = slackDirectory(clientListing([{ id: 'C1', name: 'open' }]));
    assert.equal((await directory.listPublicChannels())[0].isPrivate, false);
  });
});
