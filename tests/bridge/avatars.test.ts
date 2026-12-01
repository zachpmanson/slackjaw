import assert from 'node:assert';
import { afterEach, describe, it } from 'node:test';
import { Avatars, fetchImage, photoHash, puppetProfile, slackAvatarUrl } from '../../bridge/avatars.js';
import type { VcardPhoto } from '../../bridge/vcard-stanzas.js';

const silent = { info: () => {}, warn: () => {}, error: () => {} };
const PNG = { type: 'image/png', data: Buffer.from('png bytes') };
const zach = {
  userId: 'U1',
  username: 'zach',
  displayName: 'Zach',
  avatarUrl: 'https://avatars.slack-edge.com/zach_192.png',
};

const countingFetcher = (result: () => Promise<VcardPhoto>) => {
  const urls: string[] = [];
  return {
    urls,
    fetch: (url: string) => {
      urls.push(url);
      return result();
    },
  };
};

describe('slackAvatarUrl', () => {
  it('prefers the 192 pixel image, then larger, then smaller', () => {
    assert.equal(slackAvatarUrl({ image_72: 'a', image_192: 'b', image_512: 'c' }), 'b');
    assert.equal(slackAvatarUrl({ image_72: 'a', image_512: 'c' }), 'c');
    assert.equal(slackAvatarUrl({ image_72: 'a' }), 'a');
    assert.equal(slackAvatarUrl(undefined), undefined);
  });
});

describe('Avatars', () => {
  it('hashes the image bytes with SHA-1', async () => {
    const avatars = new Avatars(async () => PNG, silent);
    const avatar = await avatars.of(zach);
    assert.equal(avatar?.hash, photoHash(PNG.data));
    assert.equal(photoHash(Buffer.from('abc')), 'a9993e364706816aba3e25717850c26c9cd0d89d');
  });

  it('fetches each image once', async () => {
    const fetcher = countingFetcher(async () => PNG);
    const avatars = new Avatars(fetcher.fetch, silent);
    await Promise.all([avatars.of(zach), avatars.of(zach)]);
    await avatars.of({ ...zach, displayName: 'Zachary' });
    assert.deepEqual(fetcher.urls, [zach.avatarUrl]);
  });

  it('fetches again when the profile picture changes', async () => {
    const fetcher = countingFetcher(async () => PNG);
    const avatars = new Avatars(fetcher.fetch, silent);
    await avatars.of(zach);
    await avatars.of({ ...zach, avatarUrl: 'https://avatars.slack-edge.com/zach_new_192.png' });
    assert.equal(fetcher.urls.length, 2);
  });

  it('has no avatar after a failed fetch, and tries again next time', async () => {
    let fail = true;
    const fetcher = countingFetcher(async () => {
      if (fail) {
        throw new Error('timeout');
      }
      return PNG;
    });
    const avatars = new Avatars(fetcher.fetch, silent);
    assert.equal(await avatars.of(zach), undefined);
    fail = false;
    assert.ok(await avatars.of(zach));
    assert.equal(fetcher.urls.length, 2);
  });

  it('has no avatar for a Slack person without a picture', async () => {
    const fetcher = countingFetcher(async () => PNG);
    const avatars = new Avatars(fetcher.fetch, silent);
    assert.equal(await avatars.of({ userId: 'U2' }), undefined);
    assert.equal(fetcher.urls.length, 0);
  });
});

describe('puppetProfile', () => {
  const directory = {
    slackUserFor: (jid: string) => (jid.startsWith('zach@') ? 'U1' : undefined),
    findSender: async () => zach,
    avatars: new Avatars(async () => PNG, silent),
  };

  it('gives the display name and picture of the Slack person behind a puppet', async () => {
    assert.deepEqual(await puppetProfile('zach@user.example.org/slackjaw', directory), { nick: 'Zach', photo: PNG });
  });

  it('gives the nick alone when the picture is unavailable', async () => {
    const profile = await puppetProfile('zach@user.example.org', {
      ...directory,
      avatars: new Avatars(async () => Promise.reject(new Error('404')), silent),
    });
    assert.deepEqual(profile, { nick: 'Zach', photo: undefined });
  });

  it('gives the name and icon of the bot behind a bot puppet', async () => {
    const bot = { userId: 'B0CI', botId: 'B0CI', displayName: 'CI', avatarUrl: 'https://example.org/ci.png' };
    const profile = await puppetProfile('bot-b0ci@user.example.org', {
      ...directory,
      slackBotFor: (jid) => (jid.startsWith('bot-b0ci@') ? bot : undefined),
    });
    assert.deepEqual(profile, { nick: 'CI', photo: PNG });
  });

  it('knows nothing of puppets that have not spoken', async () => {
    assert.equal(await puppetProfile('alice@user.example.org', directory), undefined);
  });
});

describe('fetchImage', () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  const serve = (body: BodyInit, headers: Record<string, string>) => {
    globalThis.fetch = async () => new Response(body, { headers });
  };

  it('reads the image and its type', async () => {
    serve(Uint8Array.from(PNG.data), { 'content-type': 'image/png; charset=binary' });
    assert.deepEqual(await fetchImage('https://avatars.slack-edge.com/a.png'), PNG);
  });

  it('only fetches over HTTPS', async () => {
    await assert.rejects(fetchImage('http://avatars.slack-edge.com/a.png'), /plain HTTP/);
  });

  it('refuses responses that are not images', async () => {
    serve('<html></html>', { 'content-type': 'text/html' });
    await assert.rejects(fetchImage('https://avatars.slack-edge.com/a.png'), /Expected an image/);
  });

  it('refuses images over the size cap', async () => {
    serve(new Uint8Array(600 * 1024), { 'content-type': 'image/png' });
    await assert.rejects(fetchImage('https://avatars.slack-edge.com/a.png'), /larger than/);
  });
});
