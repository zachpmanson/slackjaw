import assert from 'node:assert';
import { describe, it } from 'node:test';
import type { Fetcher } from '../../bridge/downloads.js';
import { FileShares } from '../../bridge/file-shares.js';
import {
  fileCaption,
  fileComment,
  fileLinkIn,
  fileNameFromUrl,
  relayXmppFile,
  type SlackFileUploads,
  shareTsIn,
} from '../../bridge/xmpp-files.js';

const HOSTS = new Set(['chat.example.org']);
const URL_ON_HOST = 'https://chat.example.org/upload/abc/def/Report%202026.pdf';
const silent = { info: () => {}, warn: () => {}, error: () => {} };

type Shares = { public?: Record<string, { ts?: string }[]>; private?: Record<string, { ts?: string }[]> };

const fakeSlack = ({
  sharedOnComplete,
  sharesByInfoCall = [],
}: {
  sharedOnComplete?: Shares;
  sharesByInfoCall?: Shares[];
} = {}) => {
  const calls: [string, unknown][] = [];
  let infoCalls = 0;
  const files: SlackFileUploads = {
    async getUploadURLExternal(args) {
      calls.push(['getUploadURLExternal', args]);
      return { upload_url: 'https://files.slack.com/upload/v1/xyz', file_id: 'F9' };
    },
    async completeUploadExternal(args) {
      calls.push(['completeUploadExternal', args]);
      return { files: [{ id: 'F9', ...(sharedOnComplete ? { shares: sharedOnComplete } : {}) }] };
    },
    async info(args) {
      calls.push(['info', args]);
      const shares = sharesByInfoCall[infoCalls++];
      return { file: { id: 'F9', ...(shares ? { shares } : {}) } };
    },
  };
  return { calls, files };
};

const NO_WAITS = [0, 0, 0];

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

  it('takes the caption from <desc>, else from the body without the link', () => {
    assert.equal(fileCaption({ body: `chart\n${URL_ON_HOST}`, oobDesc: ' Q3 chart ' }, URL_ON_HOST), 'Q3 chart');
    assert.equal(fileCaption({ body: `chart\n${URL_ON_HOST}` }, URL_ON_HOST), 'chart');
    assert.equal(fileCaption({ body: URL_ON_HOST, oobDesc: '' }, URL_ON_HOST), '');
    assert.equal(fileCaption({ body: 'just words' }, undefined), 'just words');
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
    assert.ok(shared);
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
    assert.ok(shared);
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
    assert.equal(tooLarge, undefined);
    const refused = await relayXmppFile(
      { nick: 'Bob', body: URL_ON_HOST },
      { channel: 'C1' },
      { files: fakeSlack().files, urlHosts: HOSTS, maxBytes: 1024, logger: silent, fetcher: web('x', 500).fetcher },
    );
    assert.equal(refused, undefined);
  });

  it('does nothing for messages without a file link', async () => {
    const slack = fakeSlack();
    const shared = await relayXmppFile(
      { nick: 'Bob', body: 'hello' },
      { channel: 'C1' },
      { files: slack.files, urlHosts: HOSTS, maxBytes: 1024, logger: silent, fetcher: web().fetcher },
    );
    assert.equal(shared, undefined);
    assert.deepEqual(slack.calls, []);
  });
});

describe('where Slack posted an uploaded file', () => {
  const upload = (slack: ReturnType<typeof fakeSlack>, destination: { channel: string; threadTs?: string }) =>
    relayXmppFile({ nick: 'Bob', body: URL_ON_HOST }, destination, {
      files: slack.files,
      urlHosts: HOSTS,
      maxBytes: 1024,
      logger: silent,
      fetcher: web().fetcher,
      shareWaitsMs: NO_WAITS,
    });

  it('takes the ts from the completed upload when Slack has already shared it', async () => {
    const slack = fakeSlack({ sharedOnComplete: { public: { C1: [{ ts: '1700000001.000200' }] } } });
    const shared = await upload(slack, { channel: 'C1' });
    assert.equal(await shared?.postedTs(), '1700000001.000200');
    assert.equal(
      slack.calls.some(([method]) => method === 'info'),
      false,
    );
  });

  it('asks Slack again until the share shows up when the upload finished first', async () => {
    const slack = fakeSlack({
      sharesByInfoCall: [{}, { private: { G1: [{ ts: '1700000002.000300' }] } }],
    });
    const shared = await upload(slack, { channel: 'G1', threadTs: '1700000000.000100' });
    assert.equal(await shared?.postedTs(), '1700000002.000300');
    assert.deepEqual(
      slack.calls.filter(([method]) => method === 'info'),
      [
        ['info', { file: 'F9' }],
        ['info', { file: 'F9' }],
      ],
    );
  });

  it('only takes a share in the channel it uploaded to', () => {
    assert.equal(shareTsIn({ shares: { public: { C2: [{ ts: '1' }] } } }, 'C1'), undefined);
    assert.equal(shareTsIn({ shares: { public: { C1: [{}, { ts: '2' }] } } }, 'C1'), '2');
  });

  it('takes the ts from Slack’s own file_share message, and stops asking files.info', async () => {
    const slack = fakeSlack();
    const shares = new FileShares();
    const shared = await relayXmppFile(
      { nick: 'Bob', body: URL_ON_HOST },
      { channel: 'D1' },
      {
        files: slack.files,
        urlHosts: HOSTS,
        maxBytes: 1024,
        logger: silent,
        fetcher: web().fetcher,
        shares,
        shareWaitsMs: [50, 50, 50],
      },
    );
    const posted = shared?.postedTs();
    shares.observe({ channel: 'D1', ts: '1700000003.000400', subtype: 'file_share', files: [{ id: 'F9' }] });
    assert.equal(await posted, '1700000003.000400');
    assert.equal(shared?.fileId, 'F9');
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(slack.calls.filter(([method]) => method === 'info').length, 0);
  });

  it('keeps asking when files.info fails once', async () => {
    const slack = fakeSlack({ sharesByInfoCall: [{}, { public: { C1: [{ ts: '1700000004.000500' }] } }] });
    const info = slack.files.info;
    let failed = false;
    slack.files.info = async (args) => {
      if (!failed) {
        failed = true;
        throw new Error('ratelimited');
      }
      return info(args);
    };
    const shared = await upload(slack, { channel: 'C1' });
    assert.equal(await shared?.postedTs(), '1700000004.000500');
  });

  it('gives up after a bounded number of tries', async () => {
    const slack = fakeSlack();
    const shared = await upload(slack, { channel: 'C1' });
    assert.equal(await shared?.postedTs(), undefined);
    assert.equal(slack.calls.filter(([method]) => method === 'info').length, NO_WAITS.length);
  });
});
