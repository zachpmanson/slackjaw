import assert from 'node:assert';
import { describe, it } from 'node:test';
import type { Bridges } from '../../bridge/bridges.js';
import type { XmppMention } from '../../bridge/mentions.js';
import type { Puppets, SlackSender } from '../../bridge/puppets.js';
import { relayToSlack, type SlackPost } from '../../bridge/relay-to-slack.js';
import { UserGroups } from '../../bridge/user-groups.js';
import type { XmppFormat } from '../../bridge/xmpp-format.js';
import { directMessageText } from '../../listeners/direct-messages/index.js';
import { relayToXmpp } from '../../listeners/messages/relay-to-xmpp.js';

const ROOM = 'general@muc.example.org';
const ROOT_TS = '1700000000.000100';
const silent = { info: () => {}, warn: () => {}, error: () => {} };

const postFromRoom = async (format: XmppFormat | undefined) => {
  const posts: SlackPost[] = [];
  const relay = relayToSlack({
    bridges: { channelFor: () => 'C1' },
    puppets: {
      slackUsersIn: () => ({ byNick: new Map(), byJid: new Map([['zach@user.example.org', 'U1']]) }),
    },
    rooms: { occupantAt: () => undefined },
    messageIds: {
      record: async () => {},
      byOriginId: () => undefined,
      bySlack: () => undefined,
      byStanzaId: (_room, id) =>
        id === 'root' ? { room: ROOM, stanzaId: 'root', channel: 'C1', ts: ROOT_TS } : undefined,
    },
    rootInSlack: async () => undefined,
    updateMessage: async () => assert.fail('updated'),
    deleteMessage: async () => assert.fail('deleted'),
    postMessage: async (post) => {
      posts.push(post);
      return {};
    },
    files: { files: {} as never, urlHosts: new Set(), maxBytes: 1024 },
    broadcastsIn: () => true,
    userGroupHandles: async () => new Map(),
    xmppFormat: format,
    logger: silent,
  });
  const quote = '> Zach: **where**?\n';
  const body = `${quote}**pizza** for @Zach`;
  const begin = Array.from(body).indexOf('@');
  await relay({
    room: ROOM,
    nick: 'bot',
    body,
    mentions: [{ begin, end: begin + 5, jid: 'zach@user.example.org' }],
    reply: { id: 'root', fallback: [{ start: 0, end: Array.from(quote).length }] },
  });
  return posts[0];
};

const speakFromSlack = async (format: XmppFormat | undefined) => {
  const spoken: { body: string; mentions: XmppMention[] }[] = [];
  const listener = relayToXmpp({
    bridges: { roomFor: () => ROOM } as unknown as Bridges,
    puppets: {
      speak: async (_room: string, _sender: SlackSender, body: string, mentions: XmppMention[]) => {
        spoken.push({ body, mentions });
        return 'stanza';
      },
      nickIn: (_room: string, sender: SlackSender) => (sender.userId === 'U2' ? 'Alice' : 'Zach'),
      jidFor: (sender: SlackSender) => `${sender.username}@user.example.org/slackjaw`,
    } as unknown as Puppets,
    messageIds: {
      record: async () => {},
      bySlack: (channel, ts) => (ts === ROOT_TS ? { room: ROOM, stanzaId: 'root', channel, ts: ROOT_TS } : undefined),
    },
    own: { userId: 'U0SLACKJAW' },
    mentions: {
      peopleIn: () => [],
      userGroups: new UserGroups(async () => [], silent),
      dates: { timeZone: 'UTC', now: () => new Date(0) },
      format,
    },
    files: { maxBytes: 1024, upload: async () => 'https://upload.example.org/file' },
    componentDomain: 'user.example.org',
  });
  const client = {
    users: {
      info: async ({ user }: { user: string }) => ({
        user: user === 'U2' ? { name: 'alice', profile: {} } : { name: 'zach', profile: {} },
      }),
    },
    conversations: {
      replies: async ({ ts }: { ts: string }) => ({ messages: [{ ts, user: 'U2', text: 'Where shall we *eat*?' }] }),
    },
  };
  await listener({
    message: { channel: 'C1', user: 'U1', text: '*pizza* for <@U2>', ts: '1700000000.000300', thread_ts: ROOT_TS },
    client,
    context: {},
    logger: silent,
  } as unknown as Parameters<typeof listener>[0]);
  return spoken[0];
};

describe('SLACKJAW_XMPP_FORMAT', () => {
  it('reads room messages as Markdown, after stripping the reply fallback', async () => {
    assert.equal((await postFromRoom('markdown'))?.text, '*pizza* for <@U1>');
    assert.equal((await postFromRoom(undefined))?.text, '**pizza** for <@U1>');
  });

  it('writes Slack messages and the quote of their thread root as Markdown', async () => {
    const quote = '> Alice: Where shall we **eat**?\n';
    assert.deepEqual(await speakFromSlack('markdown'), {
      body: `${quote}**pizza** for @Alice`,
      mentions: [
        { begin: Array.from(quote).length + 14, end: Array.from(quote).length + 20, jid: 'alice@user.example.org' },
      ],
    });
    assert.equal((await speakFromSlack(undefined))?.body, '> Alice: Where shall we *eat*?\n*pizza* for @Alice');
  });

  it('writes direct messages as Markdown', async () => {
    const client = { users: { info: async () => ({ user: { name: 'zach', profile: {} } }) } };
    const { body, mentions } = await directMessageText(
      client as never,
      '_hi_ <@U1>',
      'user.example.org',
      undefined,
      'markdown',
    );
    assert.equal(body, '*hi* @zach');
    assert.deepEqual(mentions, [{ begin: 5, end: 10, jid: 'zach@user.example.org' }]);
  });
});
