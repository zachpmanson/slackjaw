import assert from 'node:assert';
import { describe, it } from 'node:test';
import { FileShares } from '../../bridge/file-shares.js';

describe('FileShares', () => {
  it('finds a share seen before anyone asked', async () => {
    const shares = new FileShares();
    shares.observe({ channel: 'C1', ts: '1.1', subtype: 'file_share', files: [{ id: 'F1' }, { id: 'F2' }] });
    assert.equal(await shares.waitFor('F2', 'C1', 0), '1.1');
  });

  it('answers everyone waiting when the share arrives', async () => {
    const shares = new FileShares();
    const first = shares.waitFor('F1', 'G1', 1000);
    const second = shares.waitFor('F1', 'G1', 1000);
    shares.observe({ channel: 'G1', ts: '2.2', files: [{ id: 'F1' }] });
    assert.deepEqual(await Promise.all([first, second]), ['2.2', '2.2']);
  });

  it('gives up after the timeout', async () => {
    assert.equal(await new FileShares().waitFor('F1', 'C1', 5), undefined);
  });

  it('ignores the file in another channel, edits and deletes', async () => {
    const shares = new FileShares();
    const waiting = shares.waitFor('F1', 'C1', 20);
    shares.observe({ channel: 'C2', ts: '3.3', files: [{ id: 'F1' }] });
    shares.observe({ channel: 'C1', ts: '3.4', subtype: 'message_changed', files: [{ id: 'F1' }] });
    assert.equal(await waiting, undefined);
  });

  it('keeps only the latest shares', async () => {
    const shares = new FileShares(1);
    shares.observe({ channel: 'C1', ts: '4.1', files: [{ id: 'F1' }] });
    shares.observe({ channel: 'C1', ts: '4.2', files: [{ id: 'F2' }] });
    assert.equal(await shares.waitFor('F1', 'C1', 0), undefined);
    assert.equal(await shares.waitFor('F2', 'C1', 0), '4.2');
  });
});
