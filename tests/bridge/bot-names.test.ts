import assert from 'node:assert';
import { describe, it } from 'node:test';
import { checkBotJid, checkPassword, checkUsername, generatePassword } from '../../bridge/bot-names.js';

const DOMAINS = new Set(['chat.example.org', 'bots.example.org']);

describe('checkUsername', () => {
  it('accepts lowercase letters, digits, dots, hyphens and underscores', () => {
    assert.deepEqual(checkUsername(' ping-bot_2.x '), { ok: true, value: 'ping-bot_2.x' });
  });

  it('refuses capitals instead of lowercasing them', () => {
    assert.deepEqual(checkUsername('PingBot'), { ok: false, problem: 'Use lowercase letters only.' });
  });

  it('refuses empty, long and unsafe names', () => {
    for (const name of [
      '',
      '   ',
      'a'.repeat(33),
      'ping bot',
      'ping@bot',
      'ping/bot',
      '-ping',
      'ping.',
      'pi..ng',
      'pïng',
    ]) {
      assert.equal(checkUsername(name).ok, false, name);
    }
    assert.equal(checkUsername('a'.repeat(32)).ok, true);
  });
});

describe('checkPassword', () => {
  it('needs 12 to 256 characters without spaces at the ends or control characters', () => {
    assert.equal(checkPassword('correct horse battery').ok, true);
    assert.equal(checkPassword('short').ok, false);
    assert.equal(checkPassword('x'.repeat(257)).ok, false);
    assert.equal(checkPassword(' padded password ').ok, false);
    assert.equal(checkPassword('tab\there password').ok, false);
  });
});

describe('generatePassword', () => {
  it('makes a different password of at least 24 URL-safe characters each time', () => {
    const first = generatePassword();
    assert.match(first, /^[A-Za-z0-9_-]{24,}$/);
    assert.notEqual(generatePassword(), first);
  });
});

describe('checkBotJid', () => {
  it('reads a bare address on an allowed domain, lowercased', () => {
    assert.deepEqual(checkBotJid('PingBot@Chat.Example.org', DOMAINS), { ok: true, value: 'pingbot@chat.example.org' });
  });

  it('reads the address out of a Slack mailto link', () => {
    assert.deepEqual(checkBotJid('<mailto:pingbot@bots.example.org|pingbot@bots.example.org>', DOMAINS), {
      ok: true,
      value: 'pingbot@bots.example.org',
    });
  });

  it('refuses other domains, full addresses and non-addresses', () => {
    assert.deepEqual(checkBotJid('pingbot@evil.example.com', DOMAINS), {
      ok: false,
      problem: 'Bots must be on chat.example.org or bots.example.org, not evil.example.com.',
    });
    for (const jid of ['pingbot@chat.example.org/phone', 'pingbot', '@chat.example.org', 'a b@chat.example.org']) {
      assert.equal(checkBotJid(jid, DOMAINS).ok, false, jid);
    }
  });
});
