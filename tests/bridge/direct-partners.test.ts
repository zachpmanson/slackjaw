import assert from 'node:assert';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { DirectPartners } from '../../bridge/direct-partners.js';

const silent = { info: () => {}, warn: () => {}, error: () => {} };
const tempFile = async () => join(await mkdtemp(join(tmpdir(), 'slackjaw-')), 'direct-messages.json');

describe('DirectPartners', () => {
  it('remembers each Slack person’s XMPP partner across restarts', async () => {
    const path = await tempFile();
    const partners = await DirectPartners.load(path, silent);
    assert.equal(partners.partnerOf('U1'), undefined);
    await partners.remember('U1', 'zach@chat.example.org');
    const reloaded = await DirectPartners.load(path, silent);
    assert.equal(reloaded.partnerOf('U1'), 'zach@chat.example.org');
    assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), {
      version: 1,
      partners: { U1: 'zach@chat.example.org' },
    });
  });

  it('starts over from a corrupt file', async () => {
    const path = await tempFile();
    await writeFile(path, '{"version":1,"partners":');
    const partners = await DirectPartners.load(path, silent);
    assert.equal(partners.partnerOf('U1'), undefined);
  });
});
