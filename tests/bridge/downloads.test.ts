import assert from 'node:assert';
import { describe, it } from 'node:test';
import { downloadCapped, type Fetcher, formatBytes } from '../../bridge/downloads.js';

const serving =
  (body: string, headers: Record<string, string> = {}, status = 200): Fetcher =>
  async () =>
    new Response(body, { status, headers });

describe('downloadCapped', () => {
  it('returns the bytes and content type', async () => {
    const download = await downloadCapped('https://files.example/a', {
      maxBytes: 100,
      timeoutMs: 1000,
      fetcher: serving('hello', { 'content-type': 'text/plain; charset=utf-8' }),
    });
    assert.deepEqual(download, { kind: 'file', data: Buffer.from('hello'), type: 'text/plain' });
  });

  it('sends the given headers', async () => {
    let sent: HeadersInit | undefined;
    await downloadCapped('https://files.example/a', {
      maxBytes: 100,
      timeoutMs: 1000,
      headers: { Authorization: 'Bearer xoxb' },
      fetcher: async (_url, init) => {
        sent = init?.headers;
        return new Response('x');
      },
    });
    assert.deepEqual(sent, { Authorization: 'Bearer xoxb' });
  });

  it('stops at a declared length over the cap', async () => {
    const download = await downloadCapped('https://files.example/a', {
      maxBytes: 4,
      timeoutMs: 1000,
      fetcher: serving('hello', { 'content-length': '5' }),
    });
    assert.deepEqual(download, { kind: 'too-large', size: 5 });
  });

  it('stops reading once the body passes the cap', async () => {
    const download = await downloadCapped('https://files.example/a', {
      maxBytes: 4,
      timeoutMs: 1000,
      fetcher: serving('hello'),
    });
    assert.deepEqual(download, { kind: 'too-large' });
  });

  it('fails on an HTTP error', async () => {
    await assert.rejects(
      downloadCapped('https://files.example/a', { maxBytes: 4, timeoutMs: 1000, fetcher: serving('no', {}, 403) }),
      /HTTP 403/,
    );
  });
});

describe('formatBytes', () => {
  it('uses one decimal below ten and whole numbers above', () => {
    assert.equal(formatBytes(512), '512 B');
    assert.equal(formatBytes(1536), '1.5 KB');
    assert.equal(formatBytes(40 * 1024 * 1024), '40 MB');
    assert.equal(formatBytes(3 * 1024 * 1024 * 1024), '3.0 GB');
  });
});
