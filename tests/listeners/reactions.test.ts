import assert from 'node:assert';
import { describe, it } from 'node:test';
import type { Element } from '@xmpp/xml';
import { emptyMessageIdState, MessageIds, type RelayedMessage } from '../../bridge/message-ids.js';
import { ReactionTally } from '../../bridge/reactions.js';
import { SLACK_METADATA } from '../../bridge/slack-metadata.js';
import { relayReactionsToSlack } from '../../listeners/reactions/relay-to-slack.js';
import { relayReactionToXmpp } from '../../listeners/reactions/relay-to-xmpp.js';

const ROOM = 'general@muc.example.org';
const BOT = 'UBOT';
const silent = { info: () => {}, warn: () => {}, error: () => {} };
const RELAYED: RelayedMessage = { room: ROOM, stanzaId: 'room-1', channel: 'C1', ts: '1700000000.000100' };
const FROM_XMPP: RelayedMessage = { ...RELAYED, originId: 'origin-1', messageId: 'id-1', sender: 'alice' };

type SlackReaction = { name: string; users: string[] };

const slackSide = (initial: SlackReaction[] = []) => {
  const reacted: string[] = [];
  const extras: Element[][] = [];
  const infos: string[] = [];
  const state = { reactions: initial };
  const listener = relayReactionToXmpp(
    { roomFor: (channel) => (channel === 'C1' ? ROOM : undefined) },
    {
      react: async (room, sender, messageId, reactions, extra = []) => {
        extras.push(extra);
        reacted.push(`${sender.username} in ${room} to ${messageId}: ${reactions.join(' ')}`);
      },
    },
    { bySlack: (channel, ts) => (channel === RELAYED.channel && ts === RELAYED.ts ? RELAYED : undefined) },
    BOT,
  );
  const client = {
    users: { info: async ({ user }: { user: string }) => ({ user: { name: user.toLowerCase(), profile: {} } }) },
    reactions: { get: async () => ({ message: { reactions: state.reactions } }) },
  };
  const react = (user: string, item: Record<string, unknown> = { type: 'message', channel: 'C1', ts: RELAYED.ts }) =>
    listener({
      event: { type: 'reaction_added', user, reaction: 'x', item },
      client,
      logger: { ...silent, info: (message: string) => infos.push(message) },
    } as unknown as Parameters<typeof listener>[0]);
  return { reacted, extras, infos, state, react };
};

describe('relayReactionToXmpp', () => {
  it("sends the person's whole set of reactions on the message from their puppet", async () => {
    const { reacted, react } = slackSide([
      { name: 'tada', users: ['U1', 'U2'] },
      { name: '+1::skin-tone-3', users: ['U1'] },
      { name: 'eyes', users: ['U2'] },
    ]);
    await react('U1');
    assert.deepEqual(reacted, [`u1 in ${ROOM} to room-1: 🎉 👍🏼`]);
  });

  it('sends an empty set when the person took their last reaction back', async () => {
    const { reacted, state, react } = slackSide([{ name: 'tada', users: ['U1'] }]);
    await react('U1');
    state.reactions = [];
    await react('U1');
    assert.deepEqual(reacted, [`u1 in ${ROOM} to room-1: 🎉`, `u1 in ${ROOM} to room-1: `]);
  });

  it('leaves custom emoji out and sends nothing when the set did not change', async () => {
    const { reacted, infos, state, react } = slackSide([{ name: 'tada', users: ['U1'] }]);
    await react('U1');
    state.reactions = [
      { name: 'tada', users: ['U1'] },
      { name: 'partyparrot', users: ['U1'] },
    ];
    await react('U1');
    state.reactions = [{ name: 'partyparrot', users: ['U1'] }];
    await react('U1');
    assert.deepEqual(reacted, [`u1 in ${ROOM} to room-1: 🎉`, `u1 in ${ROOM} to room-1: `]);
    assert.deepEqual(infos, [
      `Skipping the Slack reaction :partyparrot: from U1 on C1 ${RELAYED.ts}: it has no Unicode emoji`,
      `Skipping the Slack reaction :partyparrot: from U1 on C1 ${RELAYED.ts}: it has no Unicode emoji`,
    ]);
  });

  it('relays 🏓, which Slack names table_tennis_paddle_and_ball', async () => {
    const { reacted, react } = slackSide([{ name: 'table_tennis_paddle_and_ball', users: ['U1'] }]);
    await react('U1');
    assert.deepEqual(reacted, [`u1 in ${ROOM} to room-1: 🏓`]);
  });

  it('names the reactor and the Slack message they reacted to', async () => {
    const { extras, react } = slackSide([{ name: 'tada', users: ['U1'] }]);
    await react('U1');
    assert.deepEqual(
      extras.map((extra) => extra.find((element) => element.is('slack', SLACK_METADATA))?.attrs),
      [{ xmlns: SLACK_METADATA, channel: 'C1', ts: RELAYED.ts, thread: RELAYED.ts, user: 'U1' }],
    );
  });

  it("skips the bot's own reactions, files, unbridged channels and messages it never relayed", async () => {
    const { reacted, react } = slackSide([{ name: 'tada', users: ['U1', BOT] }]);
    await react(BOT);
    await react('U1', { type: 'file', file: 'F1' });
    await react('U1', { type: 'message', channel: 'C2', ts: RELAYED.ts });
    await react('U1', { type: 'message', channel: 'C1', ts: '1700000000.000999' });
    assert.deepEqual(reacted, []);
  });
});

const xmppSide = (failWith?: string) => {
  const calls: string[] = [];
  const reaction =
    (verb: string) =>
    async ({ channel, timestamp, name }: { channel: string; timestamp: string; name: string }) => {
      calls.push(`${verb} ${name} on ${channel} ${timestamp}`);
      if (failWith) {
        throw Object.assign(new Error(failWith), { data: { ok: false, error: failWith } });
      }
      return { ok: true };
    };
  const warnings: string[] = [];
  const messageIds = new MessageIds(emptyMessageIdState(), async () => {});
  void messageIds.record(FROM_XMPP);
  const relay = relayReactionsToSlack({
    client: { reactions: { add: reaction('add'), remove: reaction('remove') } } as never,
    bridges: { channelFor: (room) => (room === ROOM ? 'C1' : undefined) },
    messageIds,
    tally: new ReactionTally(),
    senderOf: (_room, nick) => `${nick.toLowerCase()}@example.org`,
    logger: { info: () => {}, warn: (message: string) => warnings.push(message) },
  });
  const react = (nick: string, reactions: string[], messageId = RELAYED.stanzaId, occupantId?: string) =>
    relay({ room: ROOM, nick, messageId, reactions, ...(occupantId ? { occupantId } : {}) });
  return { calls, warnings, react };
};

describe('relayReactionsToSlack', () => {
  it("adds and removes the bot's reactions as the sender changes their set", async () => {
    const { calls, react } = xmppSide();
    await react('Alice', ['🎉', '👍🏽']);
    await react('Alice', ['👍🏽']);
    assert.deepEqual(calls, [
      `add tada on C1 ${RELAYED.ts}`,
      `add +1::skin-tone-4 on C1 ${RELAYED.ts}`,
      `remove tada on C1 ${RELAYED.ts}`,
    ]);
  });

  it('keeps a reaction on Slack while another XMPP sender still has it', async () => {
    const { calls, react } = xmppSide();
    await react('Alice', ['🎉']);
    await react('Bob', ['🎉']);
    await react('Alice', []);
    assert.deepEqual(calls, [`add tada on C1 ${RELAYED.ts}`]);
    await react('Bob', []);
    assert.deepEqual(calls.at(-1), `remove tada on C1 ${RELAYED.ts}`);
  });

  it('follows a sender by occupant ID across nick changes', async () => {
    const { calls, react } = xmppSide();
    await react('Alice', ['🎉'], RELAYED.stanzaId, 'occ-1');
    await react('Alicia', [], RELAYED.stanzaId, 'occ-1');
    assert.deepEqual(calls, [`add tada on C1 ${RELAYED.ts}`, `remove tada on C1 ${RELAYED.ts}`]);
  });

  it('finds a message from XMPP by its room ID, its <origin-id> or its own id, as one message', async () => {
    const { calls, react } = xmppSide();
    await react('Alice', ['🎉'], FROM_XMPP.originId);
    await react('Bob', ['🎉'], FROM_XMPP.messageId);
    await react('Alice', [], FROM_XMPP.stanzaId);
    assert.deepEqual(calls, [`add tada on C1 ${RELAYED.ts}`]);
    await react('Bob', [], FROM_XMPP.originId);
    assert.deepEqual(calls.at(-1), `remove tada on C1 ${RELAYED.ts}`);
  });

  it('skips emoji Slack does not know and messages it never relayed', async () => {
    const { calls, react } = xmppSide();
    await react('Alice', ['🎉'], 'unknown');
    await react('Alice', ['lol', '🎉']);
    assert.deepEqual(calls, [`add tada on C1 ${RELAYED.ts}`]);
  });

  it('ignores Slack saying the bot already reacted, and warns about other refusals', async () => {
    const already = xmppSide('already_reacted');
    await already.react('Alice', ['🎉']);
    assert.deepEqual(already.warnings, []);
    const refused = xmppSide('invalid_name');
    await refused.react('Alice', ['🎉', '👍']);
    assert.equal(refused.calls.length, 2);
    assert.equal(refused.warnings.length, 2);
  });
});
