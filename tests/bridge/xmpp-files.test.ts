import assert from 'node:assert';
import { describe, it } from 'node:test';
import type { Fetcher } from '../../bridge/downloads.js';
import {
  fileComment,
  fileLinkIn,
  fileNameFromUrl,
  relayXmppFile,
  type SlackFileUploads,
} from '../../bridge/xmpp-files.js';

const HOSTS = new Set(['chat.example.org']);
const URL_ON_HOST = 'https://chat.example.org/upload/abc/def/Report%202026.pdf';
const silent = { info: () => {}, warn: () => {}, error: () => {} };

const fakeSlack = () => {
  const calls: unknown[] = [];
  const files: SlackFileUploads = {
    async getUploadURLExternal(args) {
      calls.push(['getUploadURLExternal', args]);
      return { upload_url: 'https://files.slack.com/upload/v1/xyz', file_id: 'F9' };
    },
    async completeUploadExternal(args) {
      calls.push(['completeUploadExternal', args]);
    },
  };
  return { calls, files };
};

const web = (body = 'pdf bytes', uploadStatus = 200) => {
  const requests: string[] = [];
  const fetcher: Fetcher = async (url, init) => {
    requests.push(`${init?.method ?? 'GET'} ${url}`);
    if (String(url).startsWith('https://files.slack.com/')) {
      return new Response(null, { status: uploadStatus });
    }
    return new Response(body);
  };
  return { requests, fetcher };
};

describe('fileLinkIn', () => {
  it('takes the OOB link on an upload host', () => {
    assert.equal(fileLinkIn({ body: 'look', oobUrl: URL_ON_HOST }, HOSTS), URL_ON_HOST);
  });

  it('takes a body that is only a link on an upload host', () => {
    assert.equal(fileLinkIn({ body: ` ${URL_ON_HOST}\n` }, HOSTS), URL_ON_HOST);
  });

  it('ignores links elsewhere, links with other text, and plain HTTP', () => {
    assert.equal(fileLinkIn({ body: 'https://evil.example/a.png' }, HOSTS), undefined);
    assert.equal(fileLinkIn({ body: 'x', oobUrl: 'https://127.0.0.1/api' }, HOSTS), undefined);
    assert.equal(fileLinkIn({ body: `see ${URL_ON_HOST}` }, HOSTS), undefined);
    assert.equal(fileLinkIn({ body: 'http://chat.example.org/upload/a.png' }, HOSTS), undefined);
    assert.equal(fileLinkIn({ body: URL_ON_HOST }, new Set()), undefined);
  });
});

describe('fileNameFromUrl and fileComment', () => {
  it('names the file after the last path segment', () => {
    assert.equal(fileNameFromUrl(URL_ON_HOST), 'Report 2026.pdf');
    assert.equal(fileNameFromUrl('https://chat.example.org/'), 'file');
  });

  it('attributes the file to the XMPP sender', () => {
    assert.equal(fileComment('Bob <3', ''), 'File from Bob &lt;3');
    assert.equal(fileComment('Bob', 'the *report*'), 'Bob: the *report*');
  });
});

describe('relayXmppFile', () => {
  it('uploads the file to the channel with the sender in the comment', async () => {
    const slack = fakeSlack();
    const http = web();
    const shared = await relayXmppFile(
      { nick: 'Bob', body: URL_ON_HOST, oobUrl: URL_ON_HOST },
      { channel: 'C1' },
      { files: slack.files, urlHosts: HOSTS, maxBytes: 1024, logger: silent, fetcher: http.fetcher },
    );
    assert.equal(shared, true);
    assert.deepEqual(http.requests, [`GET ${URL_ON_HOST}`, 'POST https://files.slack.com/upload/v1/xyz']);
    assert.deepEqual(slack.calls, [
      ['getUploadURLExternal', { filename: 'Report 2026.pdf', length: 9 }],
      [
        'completeUploadExternal',
        {
          files: [{ id: 'F9', title: 'Report 2026.pdf' }],
          channel_id: 'C1',
          initial_comment: 'File from Bob',
        },
      ],
    ]);
  });

  it('uploads into a thread and keeps a caption', async () => {
    const slack = fakeSlack();
    const shared = await relayXmppFile(
      { nick: 'Bob', body: `the report ${URL_ON_HOST}`, oobUrl: URL_ON_HOST },
      { channel: 'C1', threadTs: '1700000000.000100' },
      {
        files: slack.files,
        urlHosts: HOSTS,
        maxBytes: 1024,
        logger: silent,
        formatCaption: (caption) => caption.toUpperCase(),
        fetcher: web().fetcher,
      },
    );
    assert.equal(shared, true);
    assert.deepEqual(slack.calls[1], [
      'completeUploadExternal',
      {
        files: [{ id: 'F9', title: 'Report 2026.pdf' }],
        channel_id: 'C1',
        thread_ts: '1700000000.000100',
        initial_comment: 'Bob: THE REPORT',
      },
    ]);
  });

  it('leaves a file over the cap, or one it could not upload, to be posted as a link', async () => {
    const tooLarge = await relayXmppFile(
      { nick: 'Bob', body: URL_ON_HOST },
      { channel: 'C1' },
      { files: fakeSlack().files, urlHosts: HOSTS, maxBytes: 3, logger: silent, fetcher: web().fetcher },
    );
    assert.equal(tooLarge, false);
    const refused = await relayXmppFile(
      { nick: 'Bob', body: URL_ON_HOST },
      { channel: 'C1' },
      { files: fakeSlack().files, urlHosts: HOSTS, maxBytes: 1024, logger: silent, fetcher: web('x', 500).fetcher },
    );
    assert.equal(refused, false);
  });

  it('does nothing for messages without a file link', async () => {
    const slack = fakeSlack();
    const shared = await relayXmppFile(
      { nick: 'Bob', body: 'hello' },
      { channel: 'C1' },
      { files: slack.files, urlHosts: HOSTS, maxBytes: 1024, logger: silent, fetcher: web().fetcher },
    );
    assert.equal(shared, false);
    assert.deepEqual(slack.calls, []);
  });
});
