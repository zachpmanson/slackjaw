import assert from 'node:assert';
import { describe, it } from 'node:test';
import { xml } from '@xmpp/component';
import type { Element } from '@xmpp/xml';
import { conversationKey } from '../../bridge/direct-conversations.js';
import { BOT_REFUSAL_TEXT, DirectMessages, readAddressPrefix, slackHelpReply } from '../../bridge/direct-messages.js';
import type { UploadedFile } from '../../bridge/http-upload.js';
import { emptyMessageIdState, MessageIds } from '../../bridge/message-ids.js';
import type { SlackSender } from '../../bridge/puppets.js';
import type { SlackPost, SlackUpdate } from '../../bridge/relay-to-slack.js';
import type { ThreadRoot } from '../../bridge/threads.js';
import { directRelaysToSlack } from '../../listeners/direct-messages/relay-to-slack.js';
import type { ReactionsToSlack } from '../../listeners/reactions/relay-to-slack.js';

const DOMAIN = 'user.slack.example.org';
const silent = { info: () => {}, warn: () => {}, error: () => {} };
const ALICE: SlackSender = { userId: 'U1', username: 'alice', displayName: 'Alice' };
const ZACH = 'zach@chat.example.org';
const OPS = 'ops@chat.example.org';
const DM = 'D-U1';
const ZACH_DM = conversationKey(DM, ZACH);
const PUPPET = `alice@${DOMAIN}/slackjaw`;
const FILE_URL = 'https://chat.example.org/upload/abc/photo.png';
const UPLOADED_URL = 'https://chat.example.org/upload/new/notes.txt';
const ROOT_TS = '1700000000.000100';
const REPLY_TS = '1700000000.000200';
const REACTIONS = 'urn:xmpp:reactions:0';

const FILE_TS = '1800000099.000100';

const slackTs = (n: number) => `1800000000.${String(n).padStart(6, '0')}`;

const setup = ({
  failPost = false,
  messageLength,
  roots = {},
}: {
  failPost?: boolean;
  messageLength?: number;
  roots?: Record<string, ThreadRoot>;
} = {}) => {
  const posts: string[] = [];
  const slackPosts: SlackPost[] = [];
  const updates: SlackUpdate[] = [];
  const deletes: string[] = [];
  const slackReactions: string[] = [];
  const sent: Element[] = [];
  const comments: string[] = [];
  const fileThreads: (string | undefined)[] = [];
  const deletedFiles: string[] = [];
  const uploads: { from: string; filename: string }[] = [];
  const partners = new Map<string, string>();
  const messageIds = new MessageIds(emptyMessageIdState(), async () => {});
  const client = {
    reactions: {
      add: async ({ channel, timestamp, name }: { channel: string; timestamp: string; name: string }) => {
        slackReactions.push(`add ${channel} ${timestamp} ${name}`);
      },
      remove: async ({ channel, timestamp, name }: { channel: string; timestamp: string; name: string }) => {
        slackReactions.push(`remove ${channel} ${timestamp} ${name}`);
      },
    },
  } as unknown as ReactionsToSlack['client'];
  const directMessages = new DirectMessages({
    domain: DOMAIN,
    allowedDomains: new Set(['chat.example.org']),
    people: { find: async (localpart) => (localpart === 'alice' ? ALICE : undefined) },
    partners: {
      partnerOf: (userId) => partners.get(userId),
      remember: async (userId, jid) => {
        partners.set(userId, jid);
      },
    },
    slack: {
      openDm: async (userId) => `D-${userId}`,
      threadRoot: async (_channel, ts) => roots[ts],
    },
    toSlack: directRelaysToSlack({
      client,
      people: { byJid: () => new Map([[`alice@${DOMAIN}`, 'U1']]) },
      messageIds,
      rootInSlack: async () => undefined,
      postMessage: async (post) => {
        if (failPost) {
          throw new Error('channel_not_found');
        }
        posts.push(`${post.channel} ${post.username}: ${post.text}`);
        slackPosts.push(post);
        return { ts: slackTs(slackPosts.length) };
      },
      updateMessage: async (update) => {
        updates.push(update);
      },
      deleteMessage: async (channel, ts) => {
        deletes.push(`${channel} ${ts}`);
      },
      deleteFile: async (file) => {
        deletedFiles.push(file);
      },
      files: {
        files: {
          getUploadURLExternal: async () => ({ upload_url: 'https://files.slack.com/upload/v1/x', file_id: 'F9' }),
          completeUploadExternal: async ({ channel_id, thread_ts, initial_comment }) => {
            comments.push(`${channel_id} ${initial_comment}`);
            fileThreads.push(thread_ts);
            return { files: [{ id: 'F9', shares: { private: { [channel_id]: [{ ts: FILE_TS }] } } }] };
          },
          info: async () => ({}),
        },
        urlHosts: new Set(['chat.example.org']),
        maxBytes: 1024,
        fetcher: async (url) => new Response(String(url).startsWith('https://files.slack.com/') ? null : 'png'),
        shareWaitsMs: [],
      },
      ...(messageLength ? { messageLength } : {}),
      logger: silent,
    }),
    xmpp: {
      send: async (stanza) => {
        sent.push(stanza);
      },
    },
    messageIds,
    fileSharing: {
      maxBytes: 1024,
      download: async () => ({ kind: 'file', data: Buffer.from('notes'), type: 'text/plain' }),
      upload: async (from: string, file: UploadedFile) => {
        uploads.push({ from, filename: file.filename });
        return UPLOADED_URL;
      },
    },
    logger: silent,
  });
  return {
    directMessages,
    messageIds,
    posts,
    slackPosts,
    updates,
    deletes,
    slackReactions,
    sent,
    partners,
    comments,
    fileThreads,
    deletedFiles,
    uploads,
  };
};

const settled = async (done: () => boolean) => {
  for (let tries = 0; tries < 200 && !done(); tries++) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
};

const chatTo = (to: string, body: string, from = `${ZACH}/phone`, id = 'm1', ...children: Element[]) =>
  xml('message', { from, to, type: 'chat', id }, xml('body', {}, body), ...children);

const errorCondition = (stanza: Element) => stanza.getChild('error')?.children[0] as Element | undefined;

const fileTo = (
  to: string,
  url: string,
  body = url,
  { id = 'm1', desc, thread }: { id?: string; desc?: string; thread?: string } = {},
) => {
  const stanza = chatTo(to, body, `${ZACH}/phone`, id);
  stanza.append(xml('x', { xmlns: 'jabber:x:oob' }, xml('url', {}, url), ...(desc ? [xml('desc', {}, desc)] : [])));
  if (thread) {
    stanza.append(xml('thread', {}, thread));
  }
  return stanza;
};

const reactionsTo = (messageId: string, reactions: string[], from = `${ZACH}/phone`) =>
  xml(
    'message',
    { from, to: `alice@${DOMAIN}`, type: 'chat', id: 'r1' },
    xml('reactions', { xmlns: REACTIONS, id: messageId }, ...reactions.map((emoji) => xml('reaction', {}, emoji))),
  );

const retractionTo = (id: string, from = `${ZACH}/phone`) =>
  xml(
    'message',
    { from, to: `alice@${DOMAIN}`, type: 'chat', id: 'x1' },
    xml('retract', { xmlns: 'urn:xmpp:message-retract:1', id }),
    xml('fallback', { xmlns: 'urn:xmpp:fallback:0', for: 'urn:xmpp:message-retract:1' }),
    xml('body', {}, '/me retracted a previous message'),
  );

const correctionTo = (id: string, body: string, from = `${ZACH}/phone`) =>
  chatTo(`alice@${DOMAIN}`, body, from, 'c1', xml('replace', { xmlns: 'urn:xmpp:message-correct:0', id }));

const threadIn = (thread: string) => xml('thread', {}, thread);

const fromSlackIn = (
  dm: ReturnType<typeof setup>,
  body: string,
  slack: { ts: string; thread_ts?: string },
  address?: string,
) => dm.directMessages.fromSlack(ALICE, address, body, [], [], { channel: DM, ...slack });

describe('direct messages from XMPP', () => {
  it('posts a long chat message as several DMs, in order', async () => {
    const { directMessages, posts } = setup({ messageLength: 100 });
    const lines = [`a${'1'.repeat(59)}`, `b${'2'.repeat(59)}`];
    await directMessages.fromXmpp(chatTo(`alice@${DOMAIN}`, lines.join('\n')));
    assert.deepEqual(
      posts,
      lines.map((line) => `${DM} ${ZACH}: ${line}`),
    );
  });

  it('posts a chat message to a puppet as a DM from the sender’s address', async () => {
    const { directMessages, posts, sent, partners } = setup();
    await directMessages.fromXmpp(chatTo(`alice@${DOMAIN}`, 'hi *there* <b>'));
    assert.deepEqual(posts, [`${DM} ${ZACH}: hi *there* &lt;b&gt;`]);
    assert.deepEqual(sent, []);
    assert.equal(partners.get('U1'), ZACH);
  });

  it('remembers the message’s id and the Slack ts for this conversation', async () => {
    const { directMessages, messageIds } = setup();
    await directMessages.fromXmpp(chatTo(`alice@${DOMAIN}`, 'hi'));
    assert.deepEqual(messageIds.byStanzaId(ZACH_DM, 'm1'), {
      room: ZACH_DM,
      stanzaId: 'm1',
      originId: 'm1',
      sender: ZACH,
      channel: DM,
      ts: slackTs(1),
    });
    assert.equal(messageIds.bySlack(DM, slackTs(1))?.stanzaId, 'm1');
  });

  it('turns references to puppets into Slack mentions', async () => {
    const { directMessages, posts } = setup();
    const stanza = chatTo(`alice@${DOMAIN}/slackjaw`, 'see alice');
    stanza.append(
      xml('reference', {
        xmlns: 'urn:xmpp:reference:0',
        type: 'mention',
        begin: '4',
        end: '9',
        uri: `xmpp:alice@${DOMAIN}`,
      }),
    );
    await directMessages.fromXmpp(stanza);
    assert.deepEqual(posts, [`${DM} ${ZACH}: see <@U1>`]);
  });

  it('uploads a file on an allowed host into the DM', async () => {
    const { directMessages, posts, comments, partners } = setup();
    await directMessages.fromXmpp(fileTo(`alice@${DOMAIN}`, FILE_URL));
    assert.deepEqual(comments, [`${DM} File from ${ZACH}`]);
    assert.deepEqual(posts, []);
    assert.equal(partners.get('U1'), ZACH);
  });

  it('posts a link to another host as a message', async () => {
    const { directMessages, posts, comments } = setup();
    await directMessages.fromXmpp(fileTo(`alice@${DOMAIN}`, 'https://elsewhere.example.net/a.png', ''));
    assert.deepEqual(comments, []);
    assert.deepEqual(posts, [`${DM} ${ZACH}: https://elsewhere.example.net/a.png`]);
  });

  it('tells the sender that Slack bots can’t receive direct messages', async () => {
    const { directMessages, posts, sent } = setup();
    await directMessages.fromXmpp(chatTo(`bot-b0123abcd@${DOMAIN}`, 'hi'));
    assert.deepEqual(posts, []);
    assert.equal(errorCondition(sent[0])?.name, 'feature-not-implemented');
    assert.equal(sent[0].getChild('error')?.getChildText('text'), BOT_REFUSAL_TEXT);
  });

  it('refuses an unknown puppet with item-not-found', async () => {
    const { directMessages, posts, sent } = setup();
    await directMessages.fromXmpp(chatTo(`nobody@${DOMAIN}`, 'hi'));
    assert.deepEqual(posts, []);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].attrs.type, 'error');
    assert.equal(sent[0].attrs.to, `${ZACH}/phone`);
    assert.equal(errorCondition(sent[0])?.name, 'item-not-found');
  });

  it('refuses senders from domains that may not message Slack people', async () => {
    const { directMessages, posts, sent, partners } = setup();
    await directMessages.fromXmpp(chatTo(`alice@${DOMAIN}`, 'buy now', 'spam@elsewhere.example.net'));
    assert.deepEqual(posts, []);
    assert.equal(errorCondition(sent[0])?.name, 'service-unavailable');
    assert.equal(partners.size, 0);
  });

  it('tells the sender to retry when Slack refuses the message', async () => {
    const { directMessages, sent, partners } = setup({ failPost: true });
    await directMessages.fromXmpp(chatTo(`alice@${DOMAIN}`, 'hi'));
    assert.equal(errorCondition(sent[0])?.name, 'recipient-unavailable');
    assert.equal(partners.size, 0);
  });

  it('ignores chat states and errors without replying', async () => {
    const { directMessages, posts, sent } = setup();
    await directMessages.fromXmpp(
      xml(
        'message',
        { from: ZACH, to: `alice@${DOMAIN}`, type: 'chat' },
        xml('active', { xmlns: 'http://jabber.org/protocol/chatstates' }),
      ),
    );
    await directMessages.fromXmpp(
      xml('message', { from: ZACH, to: `nobody@${DOMAIN}`, type: 'error' }, xml('body', {}, 'x')),
    );
    assert.deepEqual(posts, []);
    assert.deepEqual(sent, []);
  });
});

describe('direct message files from XMPP', () => {
  const ALICE_JID = `alice@${DOMAIN}`;

  const sentFile = async (dm: ReturnType<typeof setup>, ...stanzas: Element[]) => {
    for (const stanza of stanzas) {
      await dm.directMessages.fromXmpp(stanza);
    }
    await settled(() => !!dm.messageIds.byStanzaId(ZACH_DM, 'm1'));
  };

  it('remembers the uploaded file’s Slack ts for this conversation', async () => {
    const dm = setup();
    await sentFile(dm, fileTo(ALICE_JID, FILE_URL));
    assert.deepEqual(dm.messageIds.byStanzaId(ZACH_DM, 'm1'), {
      room: ZACH_DM,
      stanzaId: 'm1',
      originId: 'm1',
      sender: ZACH,
      fileId: 'F9',
      channel: DM,
      ts: FILE_TS,
    });
  });

  it('reacts on Slack to the file, and deletes it when the sender retracts it', async () => {
    const dm = setup();
    await sentFile(dm, fileTo(ALICE_JID, FILE_URL));
    await dm.directMessages.fromXmpp(reactionsTo('m1', ['👍']));
    await dm.directMessages.fromXmpp(retractionTo('m1'));
    assert.deepEqual(dm.slackReactions, [`add ${DM} ${FILE_TS} +1`]);
    assert.deepEqual(dm.deletes, [`${DM} ${FILE_TS}`]);
    assert.deepEqual(dm.deletedFiles, ['F9']);
  });

  it('changes the file’s comment when the sender corrects its caption', async () => {
    const dm = setup();
    await sentFile(dm, fileTo(ALICE_JID, FILE_URL, `photo\n${FILE_URL}`, { desc: 'photo' }));
    await dm.directMessages.fromXmpp(correctionTo('m1', 'the beach'));
    assert.deepEqual(dm.comments, [`${DM} ${ZACH}: photo`]);
    assert.deepEqual(dm.updates, [{ channel: DM, ts: FILE_TS, text: `${ZACH}: the beach` }]);
    assert.deepEqual(dm.posts, []);
  });

  it('takes the caption from <desc>', async () => {
    const dm = setup();
    await dm.directMessages.fromXmpp(fileTo(ALICE_JID, FILE_URL, `look\n${FILE_URL}`, { desc: 'the beach' }));
    assert.deepEqual(dm.comments, [`${DM} ${ZACH}: the beach`]);
  });

  it('uploads a file into the thread of the bridged message its <thread> names, or of a reply', async () => {
    const dm = setup();
    await dm.directMessages.fromXmpp(chatTo(ALICE_JID, 'pics?', `${ZACH}/phone`, 'm0'));
    await sentFile(dm, fileTo(ALICE_JID, FILE_URL, FILE_URL, { thread: 'm0' }));
    assert.equal(dm.messageIds.byStanzaId(ZACH_DM, 'm1')?.threadTs, slackTs(1));
    const reply = fileTo(ALICE_JID, FILE_URL, FILE_URL, { id: 'm3' });
    reply.append(xml('reply', { xmlns: 'urn:xmpp:reply:0', to: ALICE_JID, id: 'm1' }));
    await dm.directMessages.fromXmpp(reply);
    await dm.directMessages.fromXmpp(fileTo(ALICE_JID, FILE_URL, FILE_URL, { id: 'm2' }));
    assert.deepEqual(dm.fileThreads, [slackTs(1), slackTs(1), undefined]);
  });

  it('puts a reply to an uploaded file in a thread under the file', async () => {
    const dm = setup();
    await sentFile(dm, fileTo(ALICE_JID, FILE_URL));
    await dm.directMessages.fromXmpp(chatTo(ALICE_JID, 'nice one', `${ZACH}/phone`, 'm2', threadIn('m1')));
    assert.equal(dm.slackPosts[0]?.thread_ts, FILE_TS);
  });
});

describe('direct message threads from XMPP', () => {
  it('posts a reply to a bridged message into its Slack thread, without the quote', async () => {
    const dm = setup();
    await fromSlackIn(dm, 'lunch?', { ts: ROOT_TS }, ZACH);
    const rootId = String(dm.sent[0].attrs.id);
    const quote = '> Alice: lunch?\n';
    await dm.directMessages.fromXmpp(
      chatTo(
        `alice@${DOMAIN}`,
        `${quote}yes`,
        `${ZACH}/phone`,
        'm2',
        xml('reply', { xmlns: 'urn:xmpp:reply:0', to: PUPPET, id: rootId }),
        xml(
          'fallback',
          { xmlns: 'urn:xmpp:fallback:0', for: 'urn:xmpp:reply:0' },
          xml('body', { start: '0', end: String(quote.length) }),
        ),
      ),
    );
    assert.deepEqual(dm.slackPosts, [{ channel: DM, text: 'yes', username: ZACH, thread_ts: ROOT_TS }]);
  });

  it('posts a message whose thread is the ts of a DM message into that thread', async () => {
    const dm = setup();
    await fromSlackIn(dm, 'lunch?', { ts: ROOT_TS }, ZACH);
    await fromSlackIn(dm, 'or dinner?', { ts: REPLY_TS, thread_ts: ROOT_TS });
    await dm.directMessages.fromXmpp(chatTo(`alice@${DOMAIN}`, 'yes', `${ZACH}/phone`, 'm2', threadIn(REPLY_TS)));
    assert.equal(dm.slackPosts[0]?.thread_ts, ROOT_TS);
  });

  it('posts a message whose thread is the XMPP id of a bridged message into that message’s thread', async () => {
    const dm = setup();
    await fromSlackIn(dm, 'lunch?', { ts: ROOT_TS }, ZACH);
    const fromSlackId = String(dm.sent[0].attrs.id);
    await dm.directMessages.fromXmpp(chatTo(`alice@${DOMAIN}`, 'a', `${ZACH}/phone`, 'm2', threadIn(fromSlackId)));
    await dm.directMessages.fromXmpp(chatTo(`alice@${DOMAIN}`, 'b', `${ZACH}/phone`, 'm3'));
    await dm.directMessages.fromXmpp(chatTo(`alice@${DOMAIN}`, 'c', `${ZACH}/phone`, 'm4', threadIn('m3')));
    assert.deepEqual(
      dm.slackPosts.map(({ text, thread_ts }) => `${text} ${thread_ts}`),
      [`a ${ROOT_TS}`, 'b undefined', `c ${slackTs(2)}`],
    );
  });

  it('posts anything else at the top level, including ids from another conversation', async () => {
    const dm = setup();
    await dm.directMessages.fromXmpp(chatTo(`alice@${DOMAIN}`, 'a', `${OPS}/desk`, 'ops-1'));
    await dm.directMessages.fromXmpp(chatTo(`alice@${DOMAIN}`, 'b', `${ZACH}/phone`, 'm2', threadIn('ops-1')));
    await dm.directMessages.fromXmpp(chatTo(`alice@${DOMAIN}`, 'c', `${ZACH}/phone`, 'm3', threadIn('nonsense')));
    assert.deepEqual(
      dm.slackPosts.map(({ thread_ts }) => thread_ts),
      [undefined, undefined, undefined],
    );
  });
});

describe('direct message edits and deletes from XMPP', () => {
  it('edits the Slack message when the sender corrects it, without posting anew', async () => {
    const dm = setup();
    await dm.directMessages.fromXmpp(chatTo(`alice@${DOMAIN}`, 'lnuch?'));
    await dm.directMessages.fromXmpp(correctionTo('m1', 'lunch?'));
    assert.equal(dm.slackPosts.length, 1);
    assert.deepEqual(dm.updates, [{ channel: DM, ts: slackTs(1), text: 'lunch?' }]);
  });

  it('skips a correction of someone else’s message or of an unknown one', async () => {
    const dm = setup();
    await fromSlackIn(dm, 'lunch?', { ts: ROOT_TS }, ZACH);
    await dm.directMessages.fromXmpp(correctionTo(String(dm.sent[0].attrs.id), 'pwned'));
    await dm.directMessages.fromXmpp(correctionTo('unknown', 'hello'));
    assert.deepEqual(dm.slackPosts, []);
    assert.deepEqual(dm.updates, []);
  });

  it('deletes the Slack message when the sender retracts it, without posting the fallback', async () => {
    const dm = setup();
    await dm.directMessages.fromXmpp(chatTo(`alice@${DOMAIN}`, 'oops'));
    await dm.directMessages.fromXmpp(retractionTo('m1'));
    assert.equal(dm.slackPosts.length, 1);
    assert.deepEqual(dm.deletes, [`${DM} ${slackTs(1)}`]);
  });

  it('skips retractions of messages from Slack, from another partner, or unknown', async () => {
    const dm = setup();
    await fromSlackIn(dm, 'lunch?', { ts: ROOT_TS }, ZACH);
    await dm.directMessages.fromXmpp(chatTo(`alice@${DOMAIN}`, 'mine', `${OPS}/desk`, 'ops-1'));
    await dm.directMessages.fromXmpp(retractionTo(String(dm.sent[0].attrs.id)));
    await dm.directMessages.fromXmpp(retractionTo('ops-1'));
    await dm.directMessages.fromXmpp(retractionTo('unknown'));
    assert.deepEqual(dm.deletes, []);
    assert.equal(dm.slackPosts.length, 1);
  });

  it('refuses corrections, retractions and reactions from disallowed senders and relays none', async () => {
    const dm = setup();
    const spam = 'spam@elsewhere.example.net/x';
    await dm.directMessages.fromXmpp(chatTo(`alice@${DOMAIN}`, 'hi'));
    for (const stanza of [correctionTo('m1', 'x', spam), retractionTo('m1', spam), reactionsTo('m1', ['👍'], spam)]) {
      await dm.directMessages.fromXmpp(stanza);
    }
    assert.deepEqual(
      dm.sent.map((stanza) => errorCondition(stanza)?.name),
      ['service-unavailable', 'service-unavailable', 'service-unavailable'],
    );
    assert.deepEqual([dm.updates, dm.deletes, dm.slackReactions], [[], [], []]);
    assert.equal(dm.slackPosts.length, 1);
  });
});

describe('direct message reactions from XMPP', () => {
  it('adds and removes the bot’s reactions on messages from either side', async () => {
    const dm = setup();
    await fromSlackIn(dm, 'lunch?', { ts: ROOT_TS }, ZACH);
    await dm.directMessages.fromXmpp(chatTo(`alice@${DOMAIN}`, 'yes'));
    await dm.directMessages.fromXmpp(reactionsTo(String(dm.sent[0].attrs.id), ['👍', '🎉']));
    await dm.directMessages.fromXmpp(reactionsTo('m1', ['❤️']));
    await dm.directMessages.fromXmpp(reactionsTo('m1', []));
    assert.deepEqual(dm.slackReactions, [
      `add ${DM} ${ROOT_TS} +1`,
      `add ${DM} ${ROOT_TS} tada`,
      `add ${DM} ${slackTs(1)} heart`,
      `remove ${DM} ${slackTs(1)} heart`,
    ]);
  });

  it('skips reactions to messages of another conversation and to unknown messages', async () => {
    const dm = setup();
    await dm.directMessages.fromXmpp(chatTo(`alice@${DOMAIN}`, 'mine', `${OPS}/desk`, 'ops-1'));
    await dm.directMessages.fromXmpp(reactionsTo('ops-1', ['👍']));
    await dm.directMessages.fromXmpp(reactionsTo('unknown', ['👍']));
    assert.deepEqual(dm.slackReactions, []);
    assert.equal(dm.partners.get('U1'), OPS);
  });
});

describe('direct messages from Slack', () => {
  it('replies to whoever last messaged the person, from their puppet, with ids', async () => {
    const { directMessages, sent } = setup();
    await directMessages.fromXmpp(chatTo(`alice@${DOMAIN}`, 'hi'));
    const outcome = await directMessages.fromSlack(ALICE, undefined, 'hello back', [
      { begin: 0, end: 5, jid: `alice@${DOMAIN}` },
    ]);
    assert.deepEqual(outcome, { kind: 'sent', to: ZACH });
    const id = String(sent[0].attrs.id);
    assert.equal(
      sent[0].toString(),
      `<message from="${PUPPET}" to="${ZACH}" type="chat" id="${id}"><body>hello back</body>` +
        `<reference xmlns="urn:xmpp:reference:0" type="mention" begin="0" end="5" uri="xmpp:alice@${DOMAIN}"/>` +
        `<origin-id xmlns="urn:xmpp:sid:0" id="${id}"/></message>`,
    );
  });

  it('sends to an explicit address and keeps replying there', async () => {
    const { directMessages, sent } = setup();
    await directMessages.fromXmpp(chatTo(`alice@${DOMAIN}`, 'hi'));
    await directMessages.fromSlack(ALICE, OPS, 'one');
    await directMessages.fromSlack(ALICE, undefined, 'two');
    assert.deepEqual(
      sent.map((stanza) => stanza.attrs.to),
      [OPS, OPS],
    );
  });

  it('uploads files as the person’s puppet and sends their links', async () => {
    const { directMessages, sent, uploads } = setup();
    await directMessages.fromXmpp(chatTo(`alice@${DOMAIN}`, 'hi'));
    await directMessages.fromSlack(
      ALICE,
      undefined,
      '',
      [],
      [
        { id: 'F1', name: 'notes.txt', size: 5 },
        { id: 'F2', name: 'film.mov', size: 4096 },
      ],
    );
    assert.deepEqual(uploads, [{ from: PUPPET, filename: 'notes.txt' }]);
    assert.deepEqual(
      sent.map((stanza) => [stanza.attrs.from, stanza.attrs.to, stanza.getChildText('body')]),
      [
        [PUPPET, ZACH, UPLOADED_URL],
        [PUPPET, ZACH, 'film.mov (4.0 KB, too large to bridge)'],
      ],
    );
    assert.equal(sent[0].getChild('x', 'jabber:x:oob')?.getChildText('url'), UPLOADED_URL);
  });

  it('asks for an address when nobody has messaged the person', async () => {
    const { directMessages, sent } = setup();
    assert.deepEqual(await directMessages.fromSlack(ALICE, undefined, 'hello?'), { kind: 'no-partner' });
    assert.deepEqual(sent, []);
  });

  it('refuses addresses outside the allowed domains', async () => {
    const { directMessages, sent, partners } = setup();
    assert.deepEqual(await directMessages.fromSlack(ALICE, 'someone@elsewhere.example.net', 'hi'), {
      kind: 'not-allowed',
      address: 'someone@elsewhere.example.net',
    });
    assert.deepEqual(sent, []);
    assert.equal(partners.size, 0);
  });
});

describe('direct message threads from Slack', () => {
  it('gives a top-level message its own ts as its thread and remembers its id', async () => {
    const dm = setup();
    await fromSlackIn(dm, 'lunch?', { ts: ROOT_TS }, ZACH);
    const id = String(dm.sent[0].attrs.id);
    assert.equal(dm.sent[0].getChildText('thread'), ROOT_TS);
    assert.equal(dm.sent[0].getChild('origin-id', 'urn:xmpp:sid:0')?.attrs.id, id);
    assert.deepEqual(dm.messageIds.bySlack(DM, ROOT_TS), {
      room: ZACH_DM,
      stanzaId: id,
      originId: id,
      channel: DM,
      ts: ROOT_TS,
    });
  });

  it('makes a thread reply to a message from XMPP a reply to it, with a quote and fallback', async () => {
    const dm = setup({ roots: { [slackTs(1)]: { nick: ZACH, text: 'lunch?' } } });
    await dm.directMessages.fromXmpp(chatTo(`alice@${DOMAIN}`, 'lunch?'));
    await fromSlackIn(dm, 'yes', { ts: REPLY_TS, thread_ts: slackTs(1) });
    const reply = dm.sent[0];
    const quote = `> ${ZACH}: lunch?\n`;
    assert.equal(reply.getChildText('body'), `${quote}yes`);
    assert.equal(reply.getChildText('thread'), slackTs(1));
    assert.deepEqual(reply.getChild('reply', 'urn:xmpp:reply:0')?.attrs, {
      xmlns: 'urn:xmpp:reply:0',
      to: ZACH,
      id: 'm1',
    });
    assert.deepEqual(reply.getChild('fallback', 'urn:xmpp:fallback:0')?.getChild('body')?.attrs, {
      start: '0',
      end: String(Array.from(quote).length),
    });
    assert.equal(dm.messageIds.bySlack(DM, REPLY_TS)?.threadTs, slackTs(1));
  });

  it('quotes the person’s own root from memory when replying under it', async () => {
    const dm = setup();
    await fromSlackIn(dm, 'lunch?', { ts: ROOT_TS }, ZACH);
    await fromSlackIn(dm, 'or dinner?', { ts: REPLY_TS, thread_ts: ROOT_TS });
    const reply = dm.sent[1];
    assert.equal(reply.getChildText('body'), '> Alice: lunch?\nor dinner?');
    assert.deepEqual(reply.getChild('reply', 'urn:xmpp:reply:0')?.attrs, {
      xmlns: 'urn:xmpp:reply:0',
      to: `alice@${DOMAIN}`,
      id: String(dm.sent[0].attrs.id),
    });
  });

  it('sends only the thread when the root belongs to another conversation or is unknown', async () => {
    const dm = setup({ roots: { [slackTs(1)]: { nick: OPS, text: 'hi' } } });
    await dm.directMessages.fromXmpp(chatTo(`alice@${DOMAIN}`, 'hi', `${OPS}/desk`, 'ops-1'));
    await fromSlackIn(dm, 'yes', { ts: REPLY_TS, thread_ts: slackTs(1) }, ZACH);
    await fromSlackIn(dm, 'and', { ts: '1700000000.000300', thread_ts: '1600000000.000100' });
    for (const stanza of dm.sent) {
      assert.equal(stanza.getChild('reply', 'urn:xmpp:reply:0'), undefined);
    }
    assert.deepEqual(
      dm.sent.map((stanza) => [stanza.getChildText('body'), stanza.getChildText('thread')]),
      [
        ['yes', slackTs(1)],
        ['and', '1600000000.000100'],
      ],
    );
  });

  it('sends a thread’s files with its thread', async () => {
    const dm = setup();
    await dm.directMessages.fromSlack(ALICE, ZACH, '', [], [{ id: 'F1', name: 'notes.txt', size: 5 }], {
      channel: DM,
      ts: REPLY_TS,
      thread_ts: ROOT_TS,
    });
    assert.equal(dm.sent[0].getChildText('thread'), ROOT_TS);
    assert.equal(dm.messageIds.bySlack(DM, REPLY_TS)?.stanzaId, dm.sent[0].attrs.id);
  });

  it('sends the message text as each file’s <desc>, and the file in the thread', async () => {
    const dm = setup();
    await dm.directMessages.fromSlack(ALICE, ZACH, 'the notes', [], [{ id: 'F1', name: 'notes.txt', size: 5 }], {
      channel: DM,
      ts: REPLY_TS,
      thread_ts: ROOT_TS,
    });
    const [text, file] = dm.sent;
    assert.equal(text.getChildText('body'), 'the notes');
    assert.equal(file.getChildText('body'), UPLOADED_URL);
    assert.equal(file.getChild('x', 'jabber:x:oob')?.getChildText('desc'), 'the notes');
    assert.equal(file.getChildText('thread'), ROOT_TS);
  });

  it('sends a file without text with no <desc>', async () => {
    const dm = setup();
    await dm.directMessages.fromSlack(ALICE, ZACH, '', [], [{ id: 'F1', name: 'notes.txt', size: 5 }], {
      channel: DM,
      ts: ROOT_TS,
    });
    assert.equal(dm.sent[0].getChild('x', 'jabber:x:oob')?.getChild('desc'), undefined);
  });
});

describe('direct message edits and deletes from Slack', () => {
  it('corrects the XMPP message, keeping its thread', async () => {
    const dm = setup();
    await fromSlackIn(dm, 'lnuch?', { ts: ROOT_TS }, ZACH);
    await dm.directMessages.correctFromSlack(ALICE, { channel: DM, ts: ROOT_TS }, 'lunch?', []);
    const correction = dm.sent[1];
    assert.equal(correction.attrs.to, ZACH);
    assert.equal(correction.getChildText('body'), 'lunch?');
    assert.equal(correction.getChildText('thread'), ROOT_TS);
    assert.equal(correction.getChild('replace', 'urn:xmpp:message-correct:0')?.attrs.id, dm.sent[0].attrs.id);
  });

  it('retracts the XMPP message by its id', async () => {
    const dm = setup();
    await fromSlackIn(dm, 'oops', { ts: ROOT_TS }, ZACH);
    await dm.directMessages.retractFromSlack(ALICE, DM, ROOT_TS);
    const retraction = dm.sent[1];
    assert.equal(retraction.attrs.to, ZACH);
    assert.equal(retraction.attrs.type, 'chat');
    assert.equal(retraction.getChild('retract', 'urn:xmpp:message-retract:1')?.attrs.id, dm.sent[0].attrs.id);
  });

  it('leaves messages from XMPP and unknown messages alone', async () => {
    const dm = setup();
    await dm.directMessages.fromXmpp(chatTo(`alice@${DOMAIN}`, 'hi'));
    await dm.directMessages.correctFromSlack(ALICE, { channel: DM, ts: slackTs(1) }, 'x', []);
    await dm.directMessages.retractFromSlack(ALICE, DM, slackTs(1));
    await dm.directMessages.correctFromSlack(ALICE, { channel: DM, ts: ROOT_TS }, 'x', []);
    await dm.directMessages.retractFromSlack(ALICE, DM, ROOT_TS);
    assert.deepEqual(dm.sent, []);
  });

  it('sends nothing to a partner whose domain is no longer allowed', async () => {
    const dm = setup();
    const outsider = 'old@elsewhere.example.net';
    await dm.messageIds.record({
      room: conversationKey(DM, outsider),
      stanzaId: 'a',
      originId: 'a',
      channel: DM,
      ts: ROOT_TS,
    });
    await dm.directMessages.correctFromSlack(ALICE, { channel: DM, ts: ROOT_TS }, 'x', []);
    await dm.directMessages.retractFromSlack(ALICE, DM, ROOT_TS);
    assert.equal(dm.directMessages.reactionTarget(DM, ROOT_TS), undefined);
    assert.deepEqual(dm.sent, []);
  });
});

describe('direct message reactions from Slack', () => {
  it('reacts to the message by its message id, from either side', async () => {
    const dm = setup();
    await fromSlackIn(dm, 'lunch?', { ts: ROOT_TS }, ZACH);
    await dm.directMessages.fromXmpp(chatTo(`alice@${DOMAIN}`, 'yes'));
    await dm.directMessages.reactionTarget(DM, ROOT_TS)?.react(ALICE, ['👍']);
    await dm.directMessages.reactionTarget(DM, slackTs(1))?.react(ALICE, ['🎉']);
    const [own, theirs] = dm.sent.slice(1);
    assert.deepEqual([own.attrs.from, own.attrs.to, own.attrs.type], [PUPPET, ZACH, 'chat']);
    assert.equal(own.getChild('reactions', REACTIONS)?.attrs.id, dm.sent[0].attrs.id);
    assert.equal(own.getChild('reactions', REACTIONS)?.getChildText('reaction'), '👍');
    assert.equal(theirs.getChild('reactions', REACTIONS)?.attrs.id, 'm1');
  });

  it('has no target for a message it never relayed', () => {
    const dm = setup();
    assert.equal(dm.directMessages.reactionTarget(DM, ROOT_TS), undefined);
  });
});

describe('readAddressPrefix', () => {
  it('reads an address before a colon, as typed or as Slack links it', () => {
    assert.deepEqual(readAddressPrefix('zach@chat.example.org: hi'), { address: 'zach@chat.example.org', text: 'hi' });
    assert.deepEqual(readAddressPrefix('@Zach@chat.example.org:hi'), { address: 'zach@chat.example.org', text: 'hi' });
    assert.deepEqual(readAddressPrefix('<mailto:zach@chat.example.org|zach@chat.example.org>: hi'), {
      address: 'zach@chat.example.org',
      text: 'hi',
    });
    assert.deepEqual(readAddressPrefix('@<mailto:zach@chat.example.org|zach@chat.example.org>: hi'), {
      address: 'zach@chat.example.org',
      text: 'hi',
    });
  });

  it('leaves messages without a leading address alone', () => {
    for (const text of ['hi zach@chat.example.org: there', 'zach@chat.example.org is here', '<@U1>: hi', 'a@b: hi']) {
      assert.deepEqual(readAddressPrefix(text), { text });
    }
  });
});

describe('slackHelpReply', () => {
  it('explains how to start a conversation', () => {
    const reply = slackHelpReply({ kind: 'no-partner' }, new Set(['chat.example.org']));
    assert.match(reply, /`someone@chat\.example\.org: hello`/);
  });

  it('names the allowed domains when an address is refused', () => {
    const reply = slackHelpReply({ kind: 'not-allowed', address: 'x@evil.example' }, new Set(['chat.example.org']));
    assert.match(reply, /x@evil\.example.*chat\.example\.org/);
  });
});
