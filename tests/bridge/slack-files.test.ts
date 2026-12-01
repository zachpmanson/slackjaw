import assert from 'node:assert';
import { describe, it } from 'node:test';
import type { Download, Fetcher } from '../../bridge/downloads.js';
import type { UploadedFile } from '../../bridge/http-upload.js';
import type { SlackSender } from '../../bridge/puppets.js';
import {
  downloadSlackFile,
  type FilePuppets,
  type SlackFile,
  shareSlackFiles,
  slackFileName,
} from '../../bridge/slack-files.js';

const ROOM = 'general@muc.example';
const MB = 1024 * 1024;
const silent = { info: () => {}, warn: () => {}, error: () => {} };
const alice = { userId: 'U1', username: 'alice', displayName: 'Alice' };
const pdf: SlackFile = { id: 'F1', name: 'report.pdf', size: 3, mimetype: 'application/pdf' };

class FakePuppets implements FilePuppets {
  readonly sent: string[] = [];

  jidFor(sender: SlackSender) {
    return `${sender.username}@user.example/slackjaw`;
  }

  async speak(_room: string, sender: SlackSender, body: string) {
    this.sent.push(`${sender.username} says ${body}`);
    return `stanza-${this.sent.length}`;
  }

  async shareFile(_room: string, sender: SlackSender, url: string) {
    this.sent.push(`${sender.username} shares ${url}`);
    return `stanza-${this.sent.length}`;
  }
}

const sharing = (download: (file: SlackFile) => Promise<Download>) => {
  const uploads: { from: string; file: UploadedFile }[] = [];
  return {
    uploads,
    sharing: {
      maxBytes: 25 * MB,
      download,
      upload: async (from: string, file: UploadedFile) => {
        uploads.push({ from, file });
        return `https://up.example/${file.filename}`;
      },
    },
  };
};

describe('shareSlackFiles', () => {
  it('uploads each file as the sender and shares its link', async () => {
    const puppets = new FakePuppets();
    const files = sharing(async () => ({ kind: 'file', data: Buffer.from('pdf') }));
    await shareSlackFiles(ROOM, alice, [pdf], puppets, files.sharing, silent);
    assert.deepEqual(files.uploads, [
      {
        from: 'alice@user.example/slackjaw',
        file: { filename: 'report.pdf', contentType: 'application/pdf', data: Buffer.from('pdf') },
      },
    ]);
    assert.deepEqual(puppets.sent, ['alice shares https://up.example/report.pdf']);
  });

  it('sends the name and size of a file over the cap, without downloading it', async () => {
    const puppets = new FakePuppets();
    const files = sharing(async () => assert.fail('downloaded'));
    await shareSlackFiles(ROOM, alice, [{ ...pdf, name: 'film.mov', size: 40 * MB }], puppets, files.sharing, silent);
    assert.deepEqual(puppets.sent, ['alice says film.mov (40 MB, too large to bridge)']);
  });

  it('sends the name when the download turns out too large', async () => {
    const puppets = new FakePuppets();
    const files = sharing(async () => ({ kind: 'too-large' }));
    await shareSlackFiles(ROOM, alice, [{ id: 'F2', title: 'Notes' }], puppets, files.sharing, silent);
    assert.deepEqual(puppets.sent, ['alice says Notes (too large to bridge)']);
  });

  it('sends the name of a file it could not bridge, and carries on with the rest', async () => {
    const puppets = new FakePuppets();
    const files = sharing(async (file) => {
      if (file.id === 'F1') {
        throw new Error('Slack is down');
      }
      return { kind: 'file', data: Buffer.from('png'), type: 'image/png' };
    });
    await shareSlackFiles(ROOM, alice, [pdf, { id: 'F2', name: 'a.png' }], puppets, files.sharing, silent);
    assert.deepEqual(puppets.sent, [
      'alice says report.pdf (3 B, could not be bridged)',
      'alice shares https://up.example/a.png',
    ]);
    assert.equal(files.uploads[0].file.contentType, 'image/png');
  });

  it('returns the room ID of the first message it sent', async () => {
    const puppets = new FakePuppets();
    const files = sharing(async () => ({ kind: 'file', data: Buffer.from('png') }));
    const stanzaId = await shareSlackFiles(
      ROOM,
      alice,
      [{ id: 'F0', mode: 'tombstone' }, pdf, { id: 'F2', name: 'a.png' }],
      puppets,
      files.sharing,
      silent,
    );
    assert.equal(stanzaId, 'stanza-1');
  });

  it('skips deleted files', async () => {
    const puppets = new FakePuppets();
    const files = sharing(async () => assert.fail('downloaded'));
    await shareSlackFiles(ROOM, alice, [{ id: 'F1', mode: 'tombstone' }], puppets, files.sharing, silent);
    assert.deepEqual(puppets.sent, []);
  });
});

describe('downloadSlackFile', () => {
  const answering =
    (type: string, seen: { url?: string; init?: RequestInit } = {}): Fetcher =>
    async (url, init) => {
      seen.url = String(url);
      seen.init = init;
      return new Response('bytes', { headers: { 'content-type': type } });
    };

  it('downloads with the bot token', async () => {
    const seen: { url?: string; init?: RequestInit } = {};
    const download = await downloadSlackFile(
      'xoxb-1',
      MB,
      answering('application/pdf', seen),
    )({ ...pdf, url_private: 'https://files.slack.com/view', url_private_download: 'https://files.slack.com/dl' });
    assert.equal(download.kind, 'file');
    assert.equal(seen.url, 'https://files.slack.com/dl');
    assert.deepEqual(seen.init?.headers, { Authorization: 'Bearer xoxb-1' });
  });

  it('treats a sign-in page instead of the file as a failure', async () => {
    await assert.rejects(
      downloadSlackFile('xoxb-1', MB, answering('text/html'))({ ...pdf, url_private: 'https://files.slack.com/view' }),
      /files:read/,
    );
  });

  it('fails without a download URL', async () => {
    await assert.rejects(downloadSlackFile('xoxb-1', MB, answering('text/plain'))(pdf), /no download URL/);
  });
});

describe('slackFileName', () => {
  it('uses the name, then the title, then the ID', () => {
    assert.equal(slackFileName({ id: 'F1', name: 'a.png', title: 'A' }), 'a.png');
    assert.equal(slackFileName({ id: 'F1', title: 'A' }), 'A');
    assert.equal(slackFileName({ id: 'F1' }), 'F1');
  });
});
