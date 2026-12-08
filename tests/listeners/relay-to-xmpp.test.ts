import assert from 'node:assert';
import { describe, it } from 'node:test';
import type { Element } from '@xmpp/xml';
import type { Bridges } from '../../bridge/bridges.js';
import type { XmppMention } from '../../bridge/mentions.js';
import type { RelayedMessage } from '../../bridge/message-ids.js';
import { type PuppetRooms, Puppets, type SlackSender } from '../../bridge/puppets.js';
import { SLACK_METADATA } from '../../bridge/slack-metadata.js';
import { FALLBACKS, REPLIES } from '../../bridge/threads.js';
import { UserGroups } from '../../bridge/user-groups.js';
import { findOwnIdentity, relaySlackMessage, relayToXmpp } from '../../listeners/messages/relay-to-xmpp.js';

const CHANNEL = 'C0BRIDGE';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const silent = { info: () => {}, warn: () => {}, error: () => {} };
const noFiles = { maxBytes: 1024, upload: async () => 'https://upload.example.org/file' };
const noMentionContext = {
  peopleIn: () => [],
  userGroups: new UserGroups(async () => [], silent),
  dates: { timeZone: 'UTC', now: () => new Date(0) },
};
const ROOM = 'bridge@muc.example.org';

type Spoken = { sender: SlackSender; body: string; mentions: XmppMention[] };

const fakeClient = (calls: string[] = []) => ({
  auth: {
    test: async () => ({ ok: true, user_id: 'U0SLACKJAW', bot_id: 'B0SLACKJAW', team_id: 'T0SLACKJAW' }),
  },
  bots: {
    info: async ({ bot }: { bot: string }) => {
      calls.push(`bots.info ${bot}`);
      const bots: Record<string, object> = {
        B0SLACKJAW: { id: 'B0SLACKJAW', app_id: 'A0SLACKJAW', name: 'slackjaw' },
        B0HOOK: {
          id: 'B0HOOK',
          app_id: 'A0HOOK',
          name: 'incoming-webhook',
          icons: { image_72: 'https://example.org/hook72.png' },
        },
      };
      return { ok: true, bot: bots[bot] };
    },
  },
  users: {
    info: async ({ user }: { user: string }) => {
      calls.push(`users.info ${user}`);
      return { ok: true, user: { id: user, name: user.toLowerCase(), real_name: `Real ${user}` } };
    },
  },
  conversations: {
    info: async ({ channel }: { channel: string }) => ({ ok: true, channel: { id: channel, name: 'ops' } }),
  },
});

const relay = async (message: object, client = fakeClient(), stanzaId?: string, recorded: RelayedMessage[] = []) => {
  const spoken: Spoken[] = [];
  const errors: unknown[] = [];
  const bridges = { roomFor: (channel: string) => (channel === CHANNEL ? ROOM : undefined) } as unknown as Bridges;
  const puppets = {
    speak: async (_room: string, sender: SlackSender, body: string, mentions: XmppMention[] = []) => {
      spoken.push({ sender, body, mentions });
      return stanzaId;
    },
    nickIn: (_room: string, sender: SlackSender) => sender.displayName ?? sender.userId,
    jidFor: (sender: SlackSender) => `${sender.username}@user.example.org/slackjaw`,
  } as unknown as Puppets;
  const own = await findOwnIdentity(client as never);
  const messageIds = {
    record: async (relayed: RelayedMessage) => {
      recorded.push(relayed);
    },
    bySlack: () => undefined,
    forgetSlack: async () => {},
  };
  await relayToXmpp({
    bridges,
    puppets,
    messageIds,
    own,
    mentions: noMentionContext,
    files: noFiles,
    componentDomain: 'user.example.org',
  })({
    message: { channel: CHANNEL, ...message },
    client,
    context: { botToken: 'xoxb-test' },
    logger: { error: (error: unknown) => errors.push(error) },
  } as never);
  assert.deepEqual(errors, []);
  return spoken;
};

describe('relayToXmpp', () => {
  it('finds its own user, bot, app and team at startup', async () => {
    assert.deepEqual(await findOwnIdentity(fakeClient() as never), {
      userId: 'U0SLACKJAW',
      botId: 'B0SLACKJAW',
      appId: 'A0SLACKJAW',
      teamId: 'T0SLACKJAW',
    });
  });

  it('never relays a message it posted from XMPP back to the room', async () => {
    const posted = {
      type: 'message',
      subtype: 'bot_message',
      text: 'hello from XMPP',
      username: 'alice',
      icons: { image_48: 'https://chat.example.org/avatar/alice@chat.example.org' },
      bot_id: 'B0SLACKJAW',
      app_id: 'A0SLACKJAW',
      ts: '1764547200.000100',
    };
    assert.deepEqual(await relay(posted), []);
    assert.deepEqual(await relay({ ...posted, bot_id: 'B0OTHERINSTALL' }), []);
    assert.deepEqual(await relay({ type: 'message', user: 'U0SLACKJAW', text: 'joined', ts: '1' }), []);
  });

  it('relays an app’s Block Kit post as that bot, under its name and icon', async () => {
    const message = {
      type: 'message',
      user: 'U0DEPLOYBOT',
      bot_id: 'B0DEPLOY',
      app_id: 'A0DEPLOY',
      text: 'Deploy finished',
      bot_profile: {
        id: 'B0DEPLOY',
        app_id: 'A0DEPLOY',
        name: 'Deploybot',
        icons: { image_36: 'https://example.org/d36.png', image_72: 'https://example.org/d72.png' },
      },
      blocks: [
        { type: 'header', text: { type: 'plain_text', text: 'Deploy finished' } },
        { type: 'section', text: { type: 'mrkdwn', text: '*api* is live, thanks <@U0ALICE>' } },
      ],
      ts: '1764547200.000200',
    };
    const calls: string[] = [];
    const [spoken] = await relay(message, fakeClient(calls));
    assert.deepEqual(spoken.sender, {
      userId: 'B0DEPLOY',
      botId: 'B0DEPLOY',
      displayName: 'Deploybot',
      avatarUrl: 'https://example.org/d72.png',
    });
    assert.equal(spoken.body, 'Deploy finished\n*api* is live, thanks @Real U0ALICE');
    assert.deepEqual(
      spoken.mentions.map(({ jid }) => jid),
      ['u0alice@user.example.org'],
    );
    assert.ok(!calls.includes('users.info U0DEPLOYBOT'));
  });

  it('relays an incoming webhook’s attachment under the name it posted as', async () => {
    const message = {
      type: 'message',
      subtype: 'bot_message',
      bot_id: 'B0HOOK',
      username: 'Alertmanager',
      text: '',
      attachments: [
        {
          fallback: '[FIRING:1] HighCPU web-1',
          title: '[FIRING:1] HighCPU',
          title_link: 'https://alerts.example.org/#/alerts',
          text: 'CPU above 90% on web-1',
        },
      ],
      ts: '1764547200.000300',
    };
    const [spoken] = await relay(message);
    assert.equal(spoken.sender.displayName, 'Alertmanager');
    assert.equal(spoken.sender.avatarUrl, 'https://example.org/hook72.png');
    assert.equal(spoken.body, '[FIRING:1] HighCPU (https://alerts.example.org/#/alerts)\nCPU above 90% on web-1');
  });

  it('still relays people as themselves', async () => {
    const [spoken] = await relay({ type: 'message', user: 'U0BOB', text: 'hi', ts: '1' });
    assert.equal(spoken.sender.userId, 'U0BOB');
    assert.equal(spoken.sender.botId, undefined);
    assert.equal(spoken.body, 'hi');
  });

  it('skips a bot post with nothing readable', async () => {
    assert.deepEqual(await relay({ type: 'message', bot_id: 'B0HOOK', text: '', blocks: [{ type: 'divider' }] }), []);
  });

  it('records the Slack message with the ID the room gave it', async () => {
    const recorded: RelayedMessage[] = [];
    await relay({ user: 'U1', text: 'hi', ts: '1700000000.000200' }, fakeClient(), 'room-1', recorded);
    assert.deepEqual(recorded, [
      {
        room: ROOM,
        stanzaId: 'room-1',
        originId: recorded[0]?.originId,
        channel: CHANNEL,
        ts: '1700000000.000200',
        author: { user: 'U1' },
      },
    ]);
    assert.match(recorded[0]?.originId ?? '', UUID);
  });

  it('records the thread of a reply also sent to the channel', async () => {
    const recorded: RelayedMessage[] = [];
    await relay(
      {
        user: 'U1',
        text: 'hi',
        subtype: 'thread_broadcast',
        ts: '1700000000.000300',
        thread_ts: '1700000000.000100',
      },
      fakeClient(),
      'room-2',
      recorded,
    );
    assert.equal(recorded[0]?.threadTs, '1700000000.000100');
  });

  it('records nothing when the room gave the message no ID', async () => {
    const recorded: RelayedMessage[] = [];
    await relay({ user: 'U1', text: 'hi', ts: '1700000000.000400' }, fakeClient(), undefined, recorded);
    assert.deepEqual(recorded, []);
  });

  it('records a message with only files under the ID of its first room message', async () => {
    const recorded: RelayedMessage[] = [];
    const spoken = await relay(
      {
        user: 'U1',
        subtype: 'file_share',
        text: '',
        files: [{ id: 'F1', name: 'film.mov', size: 4096 }],
        ts: '1700000000.000500',
      },
      fakeClient(),
      'room-3',
      recorded,
    );
    assert.equal(spoken[0]?.body, 'film.mov (4.0 KB, too large to bridge)');
    assert.deepEqual(recorded, [
      { room: ROOM, stanzaId: 'room-3', channel: CHANNEL, ts: '1700000000.000500', author: { user: 'U1' } },
    ]);
  });
});

const DOMAIN = 'user.slack.example.org';
const MENTION_ROOM = 'general@muc.slack.example.org';

class FakeRooms implements PuppetRooms {
  readonly sent: { body: string; mentions: XmppMention[] }[] = [];
  readonly present = new Map<string, string>();

  isPresent(room: string, jid: string) {
    return this.present.has(`${room} ${jid}`);
  }

  occupantsIn(room: string) {
    return new Map(
      [...this.present]
        .filter(([key]) => key.startsWith(`${room} `))
        .map(([key, nick]) => [key.slice(room.length + 1), nick]),
    );
  }

  async grant() {}

  async joinAs(room: string, jid: string, nick: string) {
    this.present.set(`${room} ${jid}`, nick);
    return 'joined' as const;
  }

  async sendFile() {
    return undefined;
  }

  async react() {}

  async leaveAs(room: string, jid: string) {
    this.present.delete(`${room} ${jid}`);
  }

  async send(_room: string, _from: string, body: string, mentions: XmppMention[] = []) {
    this.sent.push({ body, mentions });
    return undefined;
  }
}

const PEOPLE: Record<string, { name: string }> = {
  U1: { name: 'zach' },
  U2: { name: 'alice' },
  U3: { name: 'bob' },
};

const client = {
  users: {
    info: async ({ user }: { user: string }) => ({ user: { ...PEOPLE[user], profile: {} } }),
  },
  conversations: { info: async () => ({ channel: {} }) },
};

const relayMention = async (text: string, user = 'U1') => {
  const rooms = new FakeRooms();
  const puppets = new Puppets(rooms, DOMAIN, silent);
  await puppets.speak(MENTION_ROOM, { userId: 'U2', username: 'alice' }, 'earlier');
  rooms.sent.length = 0;
  const bridges = { roomFor: (channel: string) => (channel === 'C1' ? MENTION_ROOM : undefined) } as unknown as Bridges;
  const handler = relayToXmpp({
    bridges,
    puppets,
    messageIds: { record: async () => {}, bySlack: () => undefined, forgetSlack: async () => {} },
    own: { userId: 'U0SLACKJAW' },
    files: noFiles,
    componentDomain: 'user.example.org',
    mentions: {
      peopleIn: (room) => (room === MENTION_ROOM ? ['zach@chat.example.org', `${MENTION_ROOM}/guest`] : []),
      peopleByNickIn: (room) => new Map(room === MENTION_ROOM ? [['Slippy', 'slippy@chat.example.org']] : []),
      userGroups: new UserGroups(async () => [{ id: 'S1', handle: 'eng', users: ['U2', 'U3'] }], silent),
      dates: { timeZone: 'UTC', now: () => new Date(0) },
    },
  });
  await handler({
    message: { channel: 'C1', user, text },
    context: {},
    client,
    logger: silent,
  } as unknown as Parameters<typeof handler>[0]);
  return rooms.sent;
};

describe('relayToXmpp mentions', () => {
  it('references the people in the room from @here', async () => {
    assert.deepEqual(await relayMention('<!here> lunch'), [
      {
        body: '@here lunch',
        mentions: [
          { begin: 0, end: 5, jid: 'zach@chat.example.org' },
          { begin: 0, end: 5, jid: `${MENTION_ROOM}/guest` },
        ],
      },
    ]);
  });

  it('references the group members who are in the room from a user group', async () => {
    assert.deepEqual(await relayMention('hi <!subteam^S1>'), [
      { body: 'hi @eng', mentions: [{ begin: 3, end: 7, jid: `alice@${DOMAIN}` }] },
    ]);
  });

  it('references people on XMPP in the room from a typed @nick or a leading nick:', async () => {
    assert.deepEqual(await relayMention('slippy: ping @Slippy, not `@slippy` or @alice'), [
      {
        body: 'slippy: ping @Slippy, not `@slippy` or @alice',
        mentions: [
          { begin: 0, end: 6, jid: 'slippy@chat.example.org' },
          { begin: 13, end: 20, jid: 'slippy@chat.example.org' },
        ],
      },
    ]);
  });

  it('formats dates', async () => {
    assert.deepEqual(await relayMention('<!date^86400^{date_long}|tomorrow>'), [
      { body: 'Friday, January 2nd, 1970', mentions: [] },
    ]);
  });
});

const THREAD_ROOM = 'general@muc.example.org';
const ROOT_TS = '1700000000.000100';

type ThreadSpoken = { body: string; mentions: XmppMention[]; extra: Element[] };

const relayThreaded = (stanzaId: string | undefined, known: RelayedMessage[] = []) => {
  const recorded: RelayedMessage[] = [];
  const spoken: ThreadSpoken[] = [];
  const repliesAsked: string[] = [];
  const bridges = { roomFor: (channel: string) => (channel === 'C1' ? THREAD_ROOM : undefined) } as unknown as Bridges;
  const puppets = {
    speak: async (_room: string, _sender: SlackSender, body: string, mentions: XmppMention[], extra: Element[]) => {
      spoken.push({ body, mentions, extra });
      return stanzaId;
    },
    nickIn: (_room: string, sender: SlackSender) => (sender.userId === 'U2' ? 'Alice' : 'Zach'),
    jidFor: (sender: SlackSender) => `${sender.username}@user.example.org/slackjaw`,
  } as unknown as Puppets;
  const listener = relayToXmpp({
    bridges,
    puppets,
    messageIds: {
      record: async (message) => {
        recorded.push(message);
      },
      bySlack: (channel, ts) => [...known, ...recorded].find((pair) => pair.channel === channel && pair.ts === ts),
      forgetSlack: async () => {},
    },
    own: { userId: 'U0SLACKJAW' },
    mentions: noMentionContext,
    files: noFiles,
    componentDomain: 'user.example.org',
  });
  const client = {
    users: {
      info: async ({ user }: { user: string }) => ({
        user: user === 'U2' ? { name: 'alice', profile: {} } : { name: 'zach', profile: {} },
      }),
    },
    conversations: {
      replies: async ({ ts }: { ts: string }) => {
        repliesAsked.push(ts);
        return { messages: [{ ts, user: 'U2', text: 'Where shall we *eat* tonight?\nSomewhere near' }] };
      },
    },
  };
  const send = (message: Record<string, unknown>) =>
    listener({ message, client, context: {}, logger: silent } as unknown as Parameters<typeof listener>[0]);
  return { recorded, spoken, repliesAsked, send };
};

const threadOf = (extra: Element[]) => extra.find((element) => element.is('thread'))?.text();

describe('relayToXmpp threads', () => {
  it('records the Slack message with the ID the room gave it', async () => {
    const { recorded, send } = relayThreaded('room-1');
    await send({ channel: 'C1', user: 'U1', text: 'hi', ts: '1700000000.000200' });
    assert.deepEqual(recorded, [
      {
        room: THREAD_ROOM,
        stanzaId: 'room-1',
        originId: recorded[0]?.originId,
        channel: 'C1',
        ts: '1700000000.000200',
        author: { user: 'U1' },
      },
    ]);
    assert.match(recorded[0]?.originId ?? '', UUID);
  });

  it('records the thread of a reply also sent to the channel', async () => {
    const { recorded, send } = relayThreaded('room-2');
    await send({
      channel: 'C1',
      user: 'U1',
      text: 'hi',
      subtype: 'thread_broadcast',
      ts: '1700000000.000300',
      thread_ts: ROOT_TS,
    });
    assert.equal(recorded[0]?.threadTs, ROOT_TS);
  });

  it('records the thread of every thread reply', async () => {
    const { recorded, send } = relayThreaded('room-2');
    await send({ channel: 'C1', user: 'U1', text: 'hi', ts: '1700000000.000300', thread_ts: ROOT_TS });
    assert.equal(recorded[0]?.threadTs, ROOT_TS);
  });

  it('records nothing when the room gave the message no ID', async () => {
    const { recorded, send } = relayThreaded(undefined);
    await send({ channel: 'C1', user: 'U1', text: 'hi', ts: '1700000000.000400' });
    assert.deepEqual(recorded, []);
  });

  it('gives a top-level message its own ts as its thread, and no reply', async () => {
    const { spoken, send } = relayThreaded('room-1');
    await send({ channel: 'C1', user: 'U1', text: 'hi', ts: ROOT_TS });
    assert.equal(spoken[0]?.body, 'hi');
    assert.equal(threadOf(spoken[0]?.extra ?? []), ROOT_TS);
    assert.deepEqual(
      spoken[0]?.extra.map((element) => element.name),
      ['thread', 'slack'],
    );
  });

  it('sends a reply to a root it relayed with only its thread, unquoted', async () => {
    const { spoken, repliesAsked, send } = relayThreaded('room-1');
    await send({ channel: 'C1', user: 'U2', text: 'Where shall we *eat* tonight?', ts: ROOT_TS });
    await send({ channel: 'C1', user: 'U1', text: 'pizza', ts: '1700000000.000300', thread_ts: ROOT_TS });
    const reply = spoken[1];
    assert.equal(reply?.body, 'pizza');
    assert.deepEqual(
      reply?.extra.map((element) => element.name),
      ['thread', 'slack'],
    );
    assert.equal(threadOf(reply?.extra ?? []), ROOT_TS);
    assert.equal(
      reply?.extra.some((element) => element.is('reply', REPLIES) || element.is('fallback', FALLBACKS)),
      false,
    );
    assert.deepEqual(repliesAsked, []);
  });

  it('keeps mentions in a thread reply where they are', async () => {
    const { spoken, send } = relayThreaded('room-1', [
      { room: THREAD_ROOM, stanzaId: 'root', channel: 'C1', ts: ROOT_TS },
    ]);
    await send({ channel: 'C1', user: 'U1', text: 'ask <@U2>', ts: '1700000000.000300', thread_ts: ROOT_TS });
    assert.equal(spoken[0]?.body, 'ask @Alice');
    assert.deepEqual(spoken[0]?.mentions, [{ begin: 4, end: 10, jid: 'alice@user.example.org' }]);
  });

  it('sends a reply to a root the room never gave an ID with only its thread', async () => {
    const { spoken, repliesAsked, send } = relayThreaded('room-1');
    await send({ channel: 'C1', user: 'U1', text: 'pizza', ts: '1700000000.000300', thread_ts: ROOT_TS });
    assert.equal(spoken[0]?.body, 'pizza');
    assert.deepEqual(
      spoken[0]?.extra.map((element) => element.name),
      ['thread', 'slack'],
    );
    assert.equal(threadOf(spoken[0]?.extra ?? []), ROOT_TS);
    assert.deepEqual(repliesAsked, []);
  });

  it('sends files shared in a thread with the thread', async () => {
    const { spoken, recorded, send } = relayThreaded('room-5');
    await send({
      channel: 'C1',
      user: 'U1',
      subtype: 'file_share',
      text: '',
      files: [{ id: 'F1', name: 'film.mov', size: 1024 * 1024 }],
      ts: '1700000000.000500',
      thread_ts: ROOT_TS,
    });
    assert.equal(spoken[0]?.body, 'film.mov (1.0 MB, too large to bridge)');
    assert.equal(threadOf(spoken[0]?.extra ?? []), ROOT_TS);
    assert.equal(recorded[0]?.threadTs, ROOT_TS);
  });
});

const slackMetadataIn = (extra: Element[]) => extra.find((element) => element.is('slack', SLACK_METADATA))?.attrs;

describe('relayToXmpp Slack metadata', () => {
  it('names a message’s Slack channel, ts, thread and sender', async () => {
    const { spoken, send } = relayThreaded('room-1');
    await send({ channel: 'C1', user: 'U1', text: 'hi', ts: ROOT_TS });
    assert.deepEqual(slackMetadataIn(spoken[0]?.extra ?? []), {
      xmlns: SLACK_METADATA,
      channel: 'C1',
      ts: ROOT_TS,
      thread: ROOT_TS,
      user: 'U1',
    });
  });

  it('names a thread reply’s own ts and its root as its thread', async () => {
    const { spoken, send } = relayThreaded('room-1');
    await send({ channel: 'C1', user: 'U1', text: 'pizza', ts: '1700000000.000300', thread_ts: ROOT_TS });
    assert.deepEqual(slackMetadataIn(spoken[0]?.extra ?? []), {
      xmlns: SLACK_METADATA,
      channel: 'C1',
      ts: '1700000000.000300',
      thread: ROOT_TS,
      user: 'U1',
    });
  });

  it('names the bot that posted a bot message', async () => {
    const { spoken, send } = relayThreaded('room-1');
    await send({
      channel: 'C1',
      subtype: 'bot_message',
      bot_id: 'B0HOOK',
      username: 'deploys',
      icons: { image_72: 'https://example.org/hook72.png' },
      text: 'deployed',
      ts: ROOT_TS,
    });
    assert.deepEqual(slackMetadataIn(spoken[0]?.extra ?? []), {
      xmlns: SLACK_METADATA,
      channel: 'C1',
      ts: ROOT_TS,
      thread: ROOT_TS,
      bot: 'B0HOOK',
    });
  });
});

describe('relaySlackMessage', () => {
  it('marks a caught-up message and its files with when they were sent in Slack, and their Slack metadata', async () => {
    const spoken: { body: string; extra: Element[] }[] = [];
    const puppets = {
      speak: async (_room: string, _sender: SlackSender, body: string, _mentions: XmppMention[], extra: Element[]) => {
        spoken.push({ body, extra });
        return undefined;
      },
      nickIn: () => 'Zach',
      jidFor: () => 'zach@user.example.org/slackjaw',
    } as unknown as Puppets;
    const relay = relaySlackMessage(
      {
        bridges: { roomFor: () => THREAD_ROOM },
        puppets,
        messageIds: { record: async () => {}, bySlack: () => undefined, forgetSlack: async () => {} },
        own: { userId: 'U0SLACKJAW' },
        mentions: noMentionContext,
        files: noFiles,
        componentDomain: 'user.example.org',
      },
      { users: { info: async () => ({ user: { name: 'zach', profile: {} } }) } } as never,
      silent,
    );
    await relay(
      { channel: 'C1', user: 'U1', text: 'late', files: [{ id: 'F1', name: 'big.mov', size: 4096 }], ts: ROOT_TS },
      new Date('2026-12-01T10:00:00Z'),
    );
    assert.deepEqual(
      spoken.map(({ body, extra }) => [body, extra.find((element) => element.is('delay', 'urn:xmpp:delay'))?.attrs]),
      [
        ['late', { xmlns: 'urn:xmpp:delay', stamp: '2026-12-01T10:00:00.000Z', from: 'user.example.org' }],
        [
          'big.mov (4.0 KB, too large to bridge)',
          { xmlns: 'urn:xmpp:delay', stamp: '2026-12-01T10:00:00.000Z', from: 'user.example.org' },
        ],
      ],
    );
    assert.deepEqual(
      spoken.map(({ extra }) => slackMetadataIn(extra)?.ts),
      [ROOT_TS, ROOT_TS],
    );
  });
});

describe('relaySlackMessage with files', () => {
  const shareFiles = async (message: Record<string, unknown>) => {
    const spoken: { body: string; extra: Element[] }[] = [];
    const shared: { url: string; extra: Element[]; desc?: string }[] = [];
    const puppets = {
      speak: async (_room: string, _sender: SlackSender, body: string, _mentions: XmppMention[], extra: Element[]) => {
        spoken.push({ body, extra });
        return 'text-id';
      },
      shareFile: async (_room: string, _sender: SlackSender, url: string, extra: Element[], desc?: string) => {
        shared.push({ url, extra, ...(desc ? { desc } : {}) });
        return 'file-id';
      },
      nickIn: () => 'Zach',
      jidFor: () => 'zach@user.example.org/slackjaw',
    } as unknown as Puppets;
    const relay = relaySlackMessage(
      {
        bridges: { roomFor: () => THREAD_ROOM },
        puppets,
        messageIds: { record: async () => {}, bySlack: () => undefined, forgetSlack: async () => {} },
        own: { userId: 'U0SLACKJAW' },
        mentions: noMentionContext,
        files: noFiles,
        componentDomain: 'user.example.org',
      },
      { users: { info: async () => ({ user: { name: 'zach', profile: {} } }) } } as never,
      silent,
      'xoxb-test',
    );
    const realFetch = globalThis.fetch;
    globalThis.fetch = async () => new Response('png', { headers: { 'content-type': 'image/png' } });
    try {
      await relay({ channel: 'C1', user: 'U1', subtype: 'file_share', ...message });
    } finally {
      globalThis.fetch = realFetch;
    }
    return { spoken, shared };
  };

  const chart = {
    id: 'F1',
    name: 'chart.png',
    size: 3,
    url_private: 'https://files.slack.com/files-pri/T1-F1/chart.png',
  };

  it('sends the message text first, then each file with the text as its <desc> and the thread', async () => {
    const { spoken, shared } = await shareFiles({
      text: 'Q3 *numbers*',
      files: [chart],
      ts: '1700000000.000300',
      thread_ts: ROOT_TS,
    });
    assert.deepEqual(
      spoken.map(({ body }) => body),
      ['Q3 *numbers*'],
    );
    assert.deepEqual(
      shared.map(({ url, extra, desc }) => [url, threadOf(extra), desc]),
      [['https://upload.example.org/file', ROOT_TS, 'Q3 *numbers*']],
    );
  });

  it('sends a file shared without text with no <desc>', async () => {
    const { shared } = await shareFiles({ text: '', files: [chart], ts: '1700000000.000300' });
    assert.deepEqual(
      shared.map(({ extra, desc }) => [threadOf(extra), desc]),
      [['1700000000.000300', undefined]],
    );
  });

  it('gives the text and every file of one Slack message the same Slack metadata', async () => {
    const { spoken, shared } = await shareFiles({
      text: 'Q3 *numbers*',
      files: [chart, { ...chart, id: 'F2', name: 'table.png' }],
      ts: '1700000000.000300',
      thread_ts: ROOT_TS,
    });
    const expected = {
      xmlns: SLACK_METADATA,
      channel: 'C1',
      ts: '1700000000.000300',
      thread: ROOT_TS,
      user: 'U1',
    };
    assert.deepEqual(
      [...spoken, ...shared].map(({ extra }) => slackMetadataIn(extra)),
      [expected, expected, expected],
    );
  });
});

describe('Slack /me actions', () => {
  it('relays a /me message as a XEP-0245 action from the sender’s puppet', async () => {
    const [spoken] = await relay({
      type: 'message',
      subtype: 'me_message',
      user: 'U0BOB',
      text: 'waves at <@U0ALICE>',
      ts: '1764547200.000900',
    });
    assert.equal(spoken.sender.userId, 'U0BOB');
    assert.equal(spoken.body, '/me waves at @Real U0ALICE');
    assert.deepEqual(spoken.mentions, [{ begin: 13, end: 26, jid: 'u0alice@user.example.org' }]);
  });

  it('keeps the formatting of an action', async () => {
    const [spoken] = await relay({ type: 'message', subtype: 'me_message', user: 'U0BOB', text: 'is *very* late' });
    assert.equal(spoken.body, '/me is *very* late');
  });

  it('does not relay a /me message from the bridge itself', async () => {
    assert.deepEqual(await relay({ type: 'message', subtype: 'me_message', user: 'U0SLACKJAW', text: 'waves' }), []);
  });
});
