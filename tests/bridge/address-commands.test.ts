import assert from 'node:assert';
import { describe, it } from 'node:test';
import { readAddressCommands } from '../../bridge/address-commands.js';

const ALLOWED = new Set(['chat.example.org']);

describe('readAddressCommands', () => {
  it('has no commands by default', () => {
    assert.deepEqual(readAddressCommands(undefined, ALLOWED), []);
    assert.deepEqual(readAddressCommands(' , ', ALLOWED), []);
  });

  it('reads each slash command and its address', () => {
    assert.deepEqual(
      readAddressCommands(' /Slippy = Slippy@chat.example.org,/beltino=beltino@chat.example.org ', ALLOWED),
      [
        { command: '/slippy', address: 'slippy@chat.example.org' },
        { command: '/beltino', address: 'beltino@chat.example.org' },
      ],
    );
  });

  it('refuses entries that are not a slash command and a bare address', () => {
    for (const value of [
      'slippy=slippy@chat.example.org',
      '/slippy',
      '/slippy=slippy',
      '/slippy=slippy@chat.example.org/bot',
    ]) {
      assert.throws(() => readAddressCommands(value, ALLOWED), /is not \/command=name@domain/);
    }
  });

  it('refuses addresses outside the direct message domains', () => {
    assert.throws(
      () => readAddressCommands('/evil=evil@elsewhere.org', ALLOWED),
      /evil@elsewhere.org is not on an XMPP_DIRECT_MESSAGE_DOMAINS domain/,
    );
  });

  it('refuses a command set twice', () => {
    assert.throws(
      () => readAddressCommands('/fox=fox@chat.example.org,/FOX=falco@chat.example.org', ALLOWED),
      /sets \/fox twice/,
    );
  });
});
