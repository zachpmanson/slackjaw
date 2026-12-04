import assert from 'node:assert';
import { describe, it } from 'node:test';
import { xml } from '@xmpp/component';
import {
  emojiToSlackReaction,
  isReactionsMessage,
  REACTIONS,
  ReactionTally,
  reactionsMessage,
  readRoomReactions,
  slackReactionToEmoji,
} from '../../bridge/reactions.js';

const ROOM = 'bridge@conference.example.org';
const OWN_NICKS = new Map([[ROOM, new Set(['slack', 'Zach'])]]);

const reactionsFrom = (from: string, id: string, reactions: string[], ...extra: ReturnType<typeof xml>[]) =>
  xml(
    'message',
    { from, type: 'groupchat' },
    xml('reactions', { xmlns: REACTIONS, id }, ...reactions.map((reaction) => xml('reaction', {}, reaction))),
    ...extra,
  );

describe('reactionsMessage', () => {
  it('sends the whole set as a groupchat message about the room message ID', () => {
    const message = reactionsMessage('zach@user.example.org/slackjaw', ROOM, 'room-1', ['🎉', '👍'], 'm1');
    assert.equal(message.attrs.type, 'groupchat');
    assert.equal(message.attrs.to, ROOM);
    assert.equal(message.attrs.id, 'm1');
    assert.equal(message.getChildText('body'), null);
    const reactions = message.getChild('reactions', REACTIONS);
    assert.equal(reactions?.attrs.id, 'room-1');
    assert.deepEqual(
      reactions?.getChildren('reaction').map((reaction) => reaction.text()),
      ['🎉', '👍'],
    );
    assert.ok(message.getChild('store', 'urn:xmpp:hints'));
  });

  it('sends an empty set to take every reaction back', () => {
    const message = reactionsMessage('zach@user.example.org/slackjaw', ROOM, 'room-1', [], 'm1');
    assert.deepEqual(message.getChild('reactions', REACTIONS)?.getChildren('reaction'), []);
  });
});

describe('readRoomReactions', () => {
  it('reads the set another occupant chose', () => {
    assert.deepEqual(readRoomReactions(reactionsFrom(`${ROOM}/alice`, 'room-1', ['🎉', ' 👍 ', '🎉', '']), OWN_NICKS), {
      room: ROOM,
      nick: 'alice',
      messageId: 'room-1',
      reactions: ['🎉', '👍'],
    });
  });

  it("reads the sender's occupant ID when the room gives one", () => {
    const withOccupantId = reactionsFrom(
      `${ROOM}/alice`,
      'room-1',
      ['🎉'],
      xml('occupant-id', { xmlns: 'urn:xmpp:occupant-id:0', id: 'occ-1' }),
    );
    assert.equal(readRoomReactions(withOccupantId, OWN_NICKS)?.occupantId, 'occ-1');
  });

  it('reads an empty set', () => {
    assert.deepEqual(readRoomReactions(reactionsFrom(`${ROOM}/alice`, 'room-1', []), OWN_NICKS)?.reactions, []);
  });

  it('skips reactions from the bridge and its puppets', () => {
    assert.equal(readRoomReactions(reactionsFrom(`${ROOM}/Zach`, 'room-1', ['🎉']), OWN_NICKS), null);
  });

  it('skips reactions from room history', () => {
    const delayed = reactionsFrom(`${ROOM}/alice`, 'room-1', ['🎉'], xml('delay', { xmlns: 'urn:xmpp:delay' }));
    assert.equal(readRoomReactions(delayed, OWN_NICKS), null);
  });

  it('skips rooms the bridge is not in, reactions without a message ID, and other messages', () => {
    assert.equal(readRoomReactions(reactionsFrom('other@conference.example.org/alice', 'r', ['🎉']), OWN_NICKS), null);
    assert.equal(readRoomReactions(reactionsFrom(`${ROOM}/alice`, '', ['🎉']), OWN_NICKS), null);
    const plain = xml('message', { from: `${ROOM}/alice`, type: 'groupchat' }, xml('body', {}, 'hi'));
    assert.equal(readRoomReactions(plain, OWN_NICKS), null);
    assert.equal(isReactionsMessage(plain), false);
    assert.equal(isReactionsMessage(reactionsFrom(`${ROOM}/alice`, 'room-1', ['🎉'])), true);
  });
});

describe('slackReactionToEmoji', () => {
  it('turns Slack reaction names into emoji, with skin tones', () => {
    assert.equal(slackReactionToEmoji('tada'), '🎉');
    assert.equal(slackReactionToEmoji('+1'), '👍');
    assert.equal(slackReactionToEmoji('thumbsup::skin-tone-4'), '👍🏽');
  });

  it("knows Slack's own names, which GitHub's emoji names lack", () => {
    assert.equal(slackReactionToEmoji('table_tennis_paddle_and_ball'), '🏓');
    assert.equal(slackReactionToEmoji('slightly_smiling_face'), '🙂');
    assert.equal(slackReactionToEmoji('ping_pong'), '🏓');
  });

  it('has no emoji for custom Slack emoji', () => {
    assert.equal(slackReactionToEmoji('partyparrot'), undefined);
  });
});

describe('emojiToSlackReaction', () => {
  it('turns emoji into Slack reaction names', () => {
    assert.equal(emojiToSlackReaction('🎉'), 'tada');
    assert.equal(emojiToSlackReaction('👍'), '+1');
  });

  it("gives Slack's own name for an emoji", () => {
    assert.equal(emojiToSlackReaction('🏓'), 'table_tennis_paddle_and_ball');
  });

  it('finds emoji sent with or without a variation selector', () => {
    assert.equal(emojiToSlackReaction('❤️'), 'heart');
    assert.equal(emojiToSlackReaction('❤'), 'heart');
  });

  it('keeps skin tones', () => {
    assert.equal(emojiToSlackReaction('👍🏽'), '+1::skin-tone-4');
    assert.equal(emojiToSlackReaction('✌🏿'), 'v::skin-tone-6');
  });

  it('has no name for text that is not one known emoji', () => {
    assert.equal(emojiToSlackReaction('lol'), undefined);
    assert.equal(emojiToSlackReaction('🎉🎉'), undefined);
  });

  it('round-trips with slackReactionToEmoji', () => {
    for (const name of ['tada', 'heart', '+1::skin-tone-2', 'joy', 'eyes', 'table_tennis_paddle_and_ball']) {
      assert.equal(emojiToSlackReaction(slackReactionToEmoji(name) as string), name);
    }
  });
});

describe('ReactionTally', () => {
  it('adds what a sender chose and removes what they took back', () => {
    const tally = new ReactionTally();
    assert.deepEqual(tally.update('m', 'alice', ['tada', '+1']), { add: ['tada', '+1'], remove: [] });
    assert.deepEqual(tally.update('m', 'alice', ['+1', 'eyes']), { add: ['eyes'], remove: ['tada'] });
    assert.deepEqual(tally.update('m', 'alice', []), { add: [], remove: ['+1', 'eyes'] });
  });

  it('adds a shared reaction once and removes it when nobody has it any more', () => {
    const tally = new ReactionTally();
    tally.update('m', 'alice', ['tada']);
    assert.deepEqual(tally.update('m', 'bob', ['tada']), { add: [], remove: [] });
    assert.deepEqual(tally.update('m', 'alice', []), { add: [], remove: [] });
    assert.deepEqual(tally.update('m', 'bob', []), { add: [], remove: ['tada'] });
  });

  it('keeps messages apart', () => {
    const tally = new ReactionTally();
    tally.update('m1', 'alice', ['tada']);
    assert.deepEqual(tally.update('m2', 'alice', ['tada']), { add: ['tada'], remove: [] });
  });

  it('forgets the messages reacted to longest ago', () => {
    const tally = new ReactionTally(2);
    tally.update('m1', 'alice', ['tada']);
    tally.update('m2', 'alice', ['tada']);
    tally.update('m3', 'alice', ['tada']);
    assert.deepEqual(tally.update('m1', 'alice', []), { add: [], remove: [] });
    assert.deepEqual(tally.update('m3', 'alice', []), { add: [], remove: ['tada'] });
  });
});
