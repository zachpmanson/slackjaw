import assert from 'node:assert';
import { describe, it } from 'node:test';
import { decodeUtf8AcrossReads, type SocketReader } from '../../bridge/utf8-reads.js';

const reader = () => {
  const written: string[] = [];
  const connection: SocketReader = {
    socket: {},
    parser: { write: (text) => written.push(text) },
    _onData: () => assert.fail('read with the original decoder'),
  };
  decodeUtf8AcrossReads(connection);
  return { connection, written };
};

describe('decodeUtf8AcrossReads', () => {
  it('keeps a character whose bytes arrive in two socket reads', () => {
    const { connection, written } = reader();
    const bytes = Buffer.from('<body>a😀é</body>');
    for (const [start, end] of [
      [0, 9],
      [9, 13],
      [13, bytes.length],
    ]) {
      connection._onData(bytes.subarray(start, end));
    }
    assert.equal(written.join(''), '<body>a😀é</body>');
  });

  it('starts afresh on a new socket', () => {
    const { connection, written } = reader();
    connection._onData(Buffer.from('😀').subarray(0, 2));
    connection.socket = {};
    connection._onData(Buffer.from('<ok/>'));
    assert.equal(written.join(''), '<ok/>');
  });
});
