import assert from 'node:assert';
import { describe, it } from 'node:test';
import type { Element } from '@xmpp/xml';
import type { Bridges } from '../../bridge/bridges.js';
import { CORRECTIONS, RETRACTION_FALLBACK, RETRACTIONS } from '../../bridge/edits.js';
import type { XmppMention } from '../../bridge/mentions.js';
import { emptyMessageIdState, MessageIds, type RelayedMessage } from '../../bridge/message-ids.js';
import type { Puppets, SlackSender } from '../../bridge/puppets.js';
import { SLACK_METADATA } from '../../bridge/slack-metadata.js';
import { UserGroups } from '../../bridge/user-groups.js';
import {
  isSlackChange,
  relayChangesToXmpp,
  relaySlackChange,
  type SlackChange,
} from '../../listeners/messages/edits-to-xmpp.js';

const CHANNEL = 'C1';
const ROOM = 'general@muc.example.org';
const OWN = { userId: 'U0SLACKJAW', botId: 'B0SLACKJAW', appId: 'A0SLACKJAW' };
const silent = { info: () => {}, warn: () => {}, error: () => {} };

type Spoken = { sender: SlackSender; body: string; mentions: XmppMention[]; extra: Element[] };

const fakeClient = {
  users: {
    info: async ({ user }: { user: string }) => ({ ok: true, user: { id: user, name: user.toLowerCase() } }),
  },
  bots: { info: async () => ({ ok: true, bot: { name: 'deploybot' } }) },
  conversations: {
    info: async () => ({ ok: true, channel: { name: 'ops' } }),
    replies: async () => ({ ok: true, messages: [{ user: 'U2', text: 'the root' }] }),
  },
};

const FROM_SLACK: RelayedMessage = { room: ROOM, stanzaId: 's1', originId: 'puppet-1', channel: CHANNEL, ts: '1.1' };
const FROM_XMPP: RelayedMessage = {
  room: ROOM,
  stanzaId: 's2',
  originId: 'm2',
  sender: 'ann',
  channel: CHANNEL,
  ts: '2.2',
};
const FILE_ONLY: RelayedMessage = { room: ROOM, stanzaId: 's3', channel: CHANNEL, ts: '3.3' };

const setUp = async () => {
  const ids = new MessageIds(emptyMessageIdState(), async () => {});
  for (const relayed of [FROM_SLACK, FROM_XMPP, FILE_ONLY]) {
    await ids.record(relayed);
  }
  const spoken: Spoken[] = [];
  const errors: unknown[] = [];
  const puppets = {
    speak: async (_room: string, sender: SlackSender, body: string, mentions: XmppMention[], extra: Element[]) => {
      spoken.push({ sender, body, mentions, extra });
      return 'correction-stanza';
    },
    nickIn: (_room: string, sender: SlackSender) => sender.username ?? sender.userId,
    jidFor: (sender: SlackSender) => `${sender.username}@user.example.org/slackjaw`,
  } as unknown as Puppets;
  const context = {
    bridges: { roomFor: (channel: string) => (channel === CHANNEL ? ROOM : undefined) } as unknown as Bridges,
    puppets,
    messageIds: ids,
    own: OWN,
    mentions: {
      peopleIn: () => [],
      userGroups: new UserGroups(async () => [], silent),
      dates: { timeZone: 'UTC', now: () => new Date(0) },
    },
    files: { maxBytes: 1024, upload: async () => 'https://upload.example.org/file' },
    componentDomain: 'user.example.org',
  };
  const relay = relaySlackChange(context, fakeClient as never, { ...silent, error: (...args) => errors.push(args) });
  return { spoken, errors, relay, context };
};

const edit = (ts: string, before: object, after: object, user = 'U1'): SlackChange => ({
  channel: CHANNEL,
  subtype: 'message_changed',
  ts: '9.9',
  message: { user, ts, edited: { ts: '9.9' }, ...after },
  previous_message: { user, ts, ...before },
});

const deletion = (ts: string, previous: object): SlackChange => ({
  channel: CHANNEL,
  subtype: 'message_deleted',
  ts: '9.9',
  deleted_ts: ts,
  previous_message: { ts, ...previous },
});

describe('isSlackChange', () => {
  it('tells edits and deletes apart from new messages', () => {
    assert.ok(isSlackChange({ subtype: 'message_changed' }));
    assert.ok(isSlackChange({ subtype: 'message_deleted' }));
    assert.ok(!isSlackChange({}));
    assert.ok(!isSlackChange({ subtype: 'thread_broadcast' }));
  });
});

describe('relaySlackChange', () => {
  it('corrects a Slack edit from the author’s puppet, pointing at the original message ID', async () => {
    const { spoken, errors, relay } = await setUp();
    await relay(edit('1.1', { text: 'helo' }, { text: 'hello <@U2> *now*' }));
    assert.deepEqual(errors, []);
    assert.equal(spoken.length, 1);
    assert.equal(spoken[0]?.sender.userId, 'U1');
    assert.equal(spoken[0]?.body, 'hello @u2 *now*');
    assert.deepEqual(spoken[0]?.mentions, [{ begin: 6, end: 9, jid: 'u2@user.example.org' }]);
    const replace = spoken[0]?.extra.find((child) => child.name === 'replace');
    assert.equal(replace?.attrs.xmlns, CORRECTIONS);
    assert.equal(replace?.attrs.id, 'puppet-1');
  });

  it('keeps a corrected /me action an action', async () => {
    const { spoken, relay } = await setUp();
    await relay(edit('1.1', { text: 'waves', subtype: 'me_message' }, { text: 'waves back', subtype: 'me_message' }));
    assert.equal(spoken[0]?.body, '/me waves back');
  });

  it('keeps a corrected thread reply in its thread', async () => {
    const { spoken, relay } = await setUp();
    await relay(edit('1.1', { text: 'old', thread_ts: '0.5' }, { text: 'new', thread_ts: '0.5' }));
    assert.equal(spoken[0]?.extra.find((child) => child.name === 'thread')?.text(), '0.5');
  });

  it('names the edited message’s Slack ts, thread and its author in the correction', async () => {
    const { spoken, relay } = await setUp();
    await relay(edit('1.1', { text: 'old', thread_ts: '0.5' }, { text: 'new', thread_ts: '0.5' }));
    assert.deepEqual(spoken[0]?.extra.find((child) => child.is('slack', SLACK_METADATA))?.attrs, {
      xmlns: SLACK_METADATA,
      channel: CHANNEL,
      ts: '1.1',
      thread: '0.5',
      user: 'U1',
    });
  });

  it('skips a change that is no edit: an unfurl or a new reply count', async () => {
    const { spoken, relay } = await setUp();
    await relay({
      ...edit('1.1', { text: 'see https://example.org' }, { text: 'see https://example.org' }),
      message: {
        user: 'U1',
        ts: '1.1',
        text: 'see https://example.org',
        attachments: [{ title: 'Example', text: 'An unfurl' }],
      },
    });
    await relay(
      edit('1.1', { text: 'same', edited: { ts: '5.5' } }, { text: 'same', edited: { ts: '5.5' }, reply_count: 2 }),
    );
    assert.deepEqual(spoken, []);
  });

  it('skips edits of messages it never relayed, file-only messages and posts from XMPP', async () => {
    const { spoken, relay } = await setUp();
    await relay(edit('8.8', { text: 'a' }, { text: 'b' }));
    await relay(edit('3.3', { text: '' }, { text: 'now with a caption' }));
    await relay({
      ...edit('2.2', { text: 'a' }, { text: 'b' }),
      message: { bot_id: OWN.botId, ts: '2.2', text: 'b', username: 'ann' },
    });
    assert.deepEqual(spoken, []);
  });

  it('never relays the bridge’s own Slack edits back to the room', async () => {
    const { spoken, relay } = await setUp();
    await relay(edit('1.1', { text: 'a' }, { text: 'b' }, OWN.userId));
    assert.deepEqual(spoken, []);
  });

  it('retracts a deleted Slack message from the author’s puppet by the room’s stanza ID', async () => {
    const { spoken, relay } = await setUp();
    await relay(deletion('1.1', { user: 'U1', text: 'oops' }));
    assert.equal(spoken.length, 1);
    assert.equal(spoken[0]?.sender.userId, 'U1');
    assert.equal(spoken[0]?.body, RETRACTION_FALLBACK);
    const retract = spoken[0]?.extra.find((child) => child.name === 'retract');
    assert.equal(retract?.attrs.xmlns, RETRACTIONS);
    assert.equal(retract?.attrs.id, 's1');
  });

  it('forgets a retracted message, so a later catch-up does not retract it again', async () => {
    const { relay, context } = await setUp();
    await relay(deletion('1.1', { user: 'U1', text: 'oops' }));
    assert.equal(context.messageIds.bySlack(CHANNEL, '1.1'), undefined);
    assert.equal(context.messageIds.bySlack(CHANNEL, '3.3')?.stanzaId, 's3');
  });

  it('retracts a deleted file-only message too', async () => {
    const { spoken, relay } = await setUp();
    await relay(deletion('3.3', { user: 'U1', files: [{ id: 'F1' }] }));
    assert.equal(spoken[0]?.extra.find((child) => child.name === 'retract')?.attrs.id, 's3');
  });

  it('retracts a thread root deleted under its replies, which Slack sends as a tombstone', async () => {
    const { spoken, relay } = await setUp();
    await relay({
      channel: CHANNEL,
      subtype: 'message_changed',
      ts: '9.9',
      message: { subtype: 'tombstone', ts: '1.1', text: 'This message was deleted.' },
      previous_message: { user: 'U1', ts: '1.1', text: 'root' },
    });
    assert.equal(spoken[0]?.extra.find((child) => child.name === 'retract')?.attrs.id, 's1');
  });

  it('retracts a tombstoned thread root once, not again when Slack changes or removes the tombstone', async () => {
    const { spoken, relay } = await setUp();
    const tombstone = { subtype: 'tombstone', user: 'USLACKBOT', ts: '1.1', text: 'This message was deleted.' };
    await relay({
      channel: CHANNEL,
      subtype: 'message_changed',
      ts: '9.9',
      message: { ...tombstone, text: 'This message was deleted.' },
      previous_message: tombstone,
    });
    await relay(deletion('1.1', tombstone));
    assert.deepEqual(spoken, []);
  });

  it('skips deletes of unknown messages, of its own posts and without the deleted message', async () => {
    const { spoken, relay } = await setUp();
    await relay(deletion('8.8', { user: 'U1', text: 'never bridged' }));
    await relay(deletion('2.2', { bot_id: OWN.botId, text: 'from XMPP' }));
    await relay({ channel: CHANNEL, subtype: 'message_deleted', ts: '9.9', deleted_ts: '1.1' });
    assert.deepEqual(spoken, []);
  });

  it('skips channels without a bridge', async () => {
    const { spoken, relay } = await setUp();
    await relay({ ...deletion('1.1', { user: 'U1', text: 'x' }), channel: 'C9' });
    assert.deepEqual(spoken, []);
  });

  it('relays changes through the live order, like new messages', async () => {
    const { spoken, context } = await setUp();
    const ordered: string[] = [];
    const listener = relayChangesToXmpp({
      ...context,
      order: {
        slackLive: async (message, relay) => {
          ordered.push(message.ts ?? '');
          await relay();
        },
      },
    });
    await listener({
      message: deletion('1.1', { user: 'U1', text: 'x' }),
      client: fakeClient,
      logger: silent,
    } as never);
    assert.deepEqual(ordered, ['9.9']);
    assert.equal(spoken.length, 1);
  });
});
