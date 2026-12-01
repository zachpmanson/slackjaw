import assert from 'node:assert';
import { describe, it } from 'node:test';
import { asXmppAction, readXmppAction, slackAction } from '../../bridge/actions.js';

const JID = 'alice@user.example.org';

describe('asXmppAction', () => {
  it('starts the body with /me and moves the mentions past it', () => {
    assert.deepEqual(asXmppAction({ body: 'waves at @Alice', mentions: [{ begin: 9, end: 15, jid: JID }] }), {
      body: '/me waves at @Alice',
      mentions: [{ begin: 13, end: 19, jid: JID }],
    });
  });
});

describe('readXmppAction', () => {
  it('reads a body starting with /me as an action and moves the mentions back', () => {
    assert.deepEqual(readXmppAction({ body: '/me waves at @Alice', mentions: [{ begin: 13, end: 19, jid: JID }] }), {
      body: 'waves at @Alice',
      mentions: [{ begin: 9, end: 15, jid: JID }],
    });
  });

  it('leaves other bodies alone', () => {
    for (const body of ['/me', '/me ', '/mean it', 'hi /me waves', ' /me waves', '/ME waves']) {
      assert.equal(readXmppAction({ body, mentions: [] }), undefined, body);
    }
  });
});

describe('slackAction', () => {
  it('shows the action in italics, line by line', () => {
    assert.equal(slackAction('waves'), '_waves_');
    assert.equal(slackAction('waves\n\nand leaves '), '_waves_\n\n_and leaves_');
  });
});
