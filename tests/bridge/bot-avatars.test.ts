import assert from 'node:assert';
import { describe, it } from 'node:test';
import { avatarFileProblem, imageTypeOf, readBotAvatar } from '../../bridge/bot-avatars.js';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]);
const GIF = Buffer.from('GIF89a....');
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.from([1, 2, 3, 4]), Buffer.from('WEBPVP8 ')]);

describe('imageTypeOf', () => {
  it('knows PNG, JPEG, GIF and WebP by their first bytes', () => {
    assert.equal(imageTypeOf(PNG), 'image/png');
    assert.equal(imageTypeOf(JPEG), 'image/jpeg');
    assert.equal(imageTypeOf(GIF), 'image/gif');
    assert.equal(imageTypeOf(Buffer.from('GIF87a')), 'image/gif');
    assert.equal(imageTypeOf(WEBP), 'image/webp');
  });

  it('refuses anything else, whatever its name says', () => {
    assert.equal(imageTypeOf(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')), undefined);
    assert.equal(imageTypeOf(Buffer.from('RIFF....WAVE')), undefined);
    assert.equal(imageTypeOf(Buffer.alloc(0)), undefined);
  });
});

describe('avatarFileProblem', () => {
  it('refuses files over 512 KB and other file types before downloading', () => {
    assert.equal(avatarFileProblem({ id: 'F1', size: 100, filetype: 'png' }), undefined);
    assert.equal(
      avatarFileProblem({ id: 'F1', size: 600 * 1024, filetype: 'png' }),
      'The avatar is 600 KB, larger than 512 KB.',
    );
    assert.equal(
      avatarFileProblem({ id: 'F1', size: 100, filetype: 'svg' }),
      'The avatar must be a PNG, JPEG, GIF or WebP image.',
    );
  });
});

describe('readBotAvatar', () => {
  it('takes the type from the bytes', () => {
    assert.deepEqual(readBotAvatar({ kind: 'file', data: PNG, type: 'image/jpeg' }), { type: 'image/png', data: PNG });
  });

  it('refuses downloads that are too large or not images', () => {
    assert.throws(() => readBotAvatar({ kind: 'too-large' }), /larger than 512 KB/);
    assert.throws(() => readBotAvatar({ kind: 'file', data: Buffer.from('<html>') }), /not a PNG/);
  });
});
