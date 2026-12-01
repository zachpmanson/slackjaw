import assert from 'node:assert';
import { describe, it } from 'node:test';
import { slackToXmpp } from '../../bridge/mentions.js';
import { markTypedNicks } from '../../bridge/typed-nicks.js';

const OCCUPANTS = new Map([
  ['slippy', 'slippy@chat.example.org'],
  ['slip', 'slip@chat.example.org'],
  ['Fox McCloud', 'fox@chat.example.org'],
  ['a&b|c', 'odd@chat.example.org'],
]);

const convert = (text: string, occupants: ReadonlyMap<string, string> = OCCUPANTS) =>
  slackToXmpp(markTypedNicks(text, occupants.keys()), { users: new Map(), channels: new Map(), occupants });

describe('typed nicks', () => {
  it('references an occupant typed as @nick anywhere', () => {
    assert.deepEqual(convert('hey @slippy, are you there?'), {
      body: 'hey @slippy, are you there?',
      mentions: [{ begin: 4, end: 11, jid: 'slippy@chat.example.org' }],
    });
  });

  it('references an occupant addressed at the start with a colon or comma', () => {
    assert.deepEqual(convert('slippy: hi').mentions, [{ begin: 0, end: 6, jid: 'slippy@chat.example.org' }]);
    assert.deepEqual(convert('slippy, hi').mentions, [{ begin: 0, end: 6, jid: 'slippy@chat.example.org' }]);
    assert.deepEqual(convert('ask slippy: hi').mentions, []);
  });

  it('matches nicks without regard to case and keeps the text as typed', () => {
    assert.deepEqual(convert('@SLIPPY hi'), {
      body: '@SLIPPY hi',
      mentions: [{ begin: 0, end: 7, jid: 'slippy@chat.example.org' }],
    });
  });

  it('prefers the longest nick and needs a word boundary after it', () => {
    assert.deepEqual(convert('@slippy @slip @slipper').mentions, [
      { begin: 0, end: 7, jid: 'slippy@chat.example.org' },
      { begin: 8, end: 13, jid: 'slip@chat.example.org' },
    ]);
  });

  it('matches nicks with spaces and characters Slack escapes', () => {
    assert.deepEqual(convert('@Fox McCloud and @a&amp;b|c'), {
      body: '@Fox McCloud and @a&b|c',
      mentions: [
        { begin: 0, end: 12, jid: 'fox@chat.example.org' },
        { begin: 17, end: 23, jid: 'odd@chat.example.org' },
      ],
    });
  });

  it('never references a nick inside code', () => {
    assert.deepEqual(convert('`@slippy` and\n```\n@slippy\n```'), {
      body: '`@slippy` and\n```\n@slippy\n```',
      mentions: [],
    });
  });

  it('leaves email addresses, links and Slack mentions alone', () => {
    assert.equal(
      markTypedNicks('me@slippy <https://x.org/@slippy|@slippy> <@U1>', OCCUPANTS.keys()),
      'me@slippy <https://x.org/@slippy|@slippy> <@U1>',
    );
  });

  it('leaves the text unchanged when nobody on XMPP is in the room', () => {
    assert.equal(markTypedNicks('@slippy hi', []), '@slippy hi');
  });

  it('only references nicks the relay names as occupants', () => {
    assert.deepEqual(convert('<!occupant^ghost|@ghost> hi'), { body: '@ghost hi', mentions: [] });
  });
});
