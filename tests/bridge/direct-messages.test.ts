import assert from 'node:assert';
import { describe, it } from 'node:test';
import { xml } from '@xmpp/component';
import type { Element } from '@xmpp/xml';
import { BOT_REFUSAL_TEXT, DirectMessages, readAddressPrefix, slackHelpReply } from '../../bridge/direct-messages.js';
import type { UploadedFile } from '../../bridge/http-upload.js';
import type { SlackSender } from '../../bridge/puppets.js';

const DOMAIN = 'user.slack.example.org';
const silent = { info: () => {}, warn: () => {}, error: () => {} };
const ALICE: SlackSender = { userId: 'U1', username: 'alice', displayName: 'Alice' };
const FILE_URL = 'https://chat.example.org/upload/abc/photo.png';
const UPLOADED_URL = 'https://chat.example.org/upload/new/notes.txt';

const setup = ({ failPost = false, messageLength }: { failPost?: boolean; messageLength?: number } = {}) => {
  const posts: string[] = [];
  const sent: Element[] = [];
  const comments: string[] = [];
  const uploads: { from: string; filename: string }[] = [];
  const partners = new Map<string, string>();
  const directMessages = new DirectMessages({
    domain: DOMAIN,
    allowedDomains: new Set(['chat.example.org']),
    people: {
      find: async (localpart) => (localpart === 'alice' ? ALICE : undefined),
      byJid: () => new Map([[`alice@${DOMAIN}`, 'U1']]),
    },
    partners: {
      partnerOf: (userId) => partners.get(userId),
      remember: async (userId, jid) => {
        partners.set(userId, jid);
      },
    },
    slack: {
      openDm: async (userId) => `D-${userId}`,
      post: async (channel, text, username) => {
        if (failPost) {
          throw new Error('channel_not_found');
        }
        posts.push(`${channel} ${username}: ${text}`);
      },
    },
    xmpp: {
      send: async (stanza) => {
        sent.push(stanza);
      },
    },
    fileUploads: {
      files: {
        getUploadURLExternal: async () => ({ upload_url: 'https://files.slack.com/upload/v1/x', file_id: 'F9' }),
        completeUploadExternal: async ({ channel_id, initial_comment }) => {
          comments.push(`${channel_id} ${initial_comment}`);
          return {};
        },
        info: async () => ({}),
      },
      urlHosts: new Set(['chat.example.org']),
      maxBytes: 1024,
      fetcher: async (url) => new Response(String(url).startsWith('https://files.slack.com/') ? null : 'png'),
    },
    fileSharing: {
      maxBytes: 1024,
      download: async () => ({ kind: 'file', data: Buffer.from('notes'), type: 'text/plain' }),
      upload: async (from: string, file: UploadedFile) => {
        uploads.push({ from, filename: file.filename });
        return UPLOADED_URL;
      },
    },
    ...(messageLength ? { messageLength } : {}),
    logger: silent,
  });
  return { directMessages, posts, sent, partners, comments, uploads };
};

const chatTo = (to: string, body: string, from = 'zach@chat.example.org/phone') =>
  xml('message', { from, to, type: 'chat', id: 'm1' }, xml('body', {}, body));

const errorCondition = (stanza: Element) => stanza.getChild('error')?.children[0] as Element | undefined;

const fileTo = (to: string, url: string, body = url) => {
  const stanza = chatTo(to, body);
  stanza.append(xml('x', { xmlns: 'jabber:x:oob' }, xml('url', {}, url)));
  return stanza;
};

describe('direct messages from XMPP', () => {
  it('posts a long chat message as several DMs, in order', async () => {
    const { directMessages, posts } = setup({ messageLength: 100 });
    const lines = [`a${'1'.repeat(59)}`, `b${'2'.repeat(59)}`];
    await directMessages.fromXmpp(chatTo(`alice@${DOMAIN}`, lines.join('\n')));
    assert.deepEqual(
      posts,
      lines.map((line) => `D-U1 zach@chat.example.org: ${line}`),
    );
  });

  it('posts a chat message to a puppet as a DM from the sender’s address', async () => {
    const { directMessages, posts, sent, partners } = setup();
    await directMessages.fromXmpp(chatTo(`alice@${DOMAIN}`, 'hi *there* <b>'));
    assert.deepEqual(posts, ['D-U1 zach@chat.example.org: hi *there* &lt;b&gt;']);
    assert.deepEqual(sent, []);
    assert.equal(partners.get('U1'), 'zach@chat.example.org');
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
    assert.deepEqual(posts, ['D-U1 zach@chat.example.org: see <@U1>']);
  });

  it('uploads a file on an allowed host into the DM', async () => {
    const { directMessages, posts, comments, partners } = setup();
    await directMessages.fromXmpp(fileTo(`alice@${DOMAIN}`, FILE_URL));
    assert.deepEqual(comments, ['D-U1 File from zach@chat.example.org']);
    assert.deepEqual(posts, []);
    assert.equal(partners.get('U1'), 'zach@chat.example.org');
  });

  it('posts a link to another host as a message', async () => {
    const { directMessages, posts, comments } = setup();
    await directMessages.fromXmpp(fileTo(`alice@${DOMAIN}`, 'https://elsewhere.example.net/a.png', ''));
    assert.deepEqual(comments, []);
    assert.deepEqual(posts, ['D-U1 zach@chat.example.org: https://elsewhere.example.net/a.png']);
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
    assert.equal(sent[0].attrs.to, 'zach@chat.example.org/phone');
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
        { from: 'zach@chat.example.org', to: `alice@${DOMAIN}`, type: 'chat' },
        xml('active', { xmlns: 'http://jabber.org/protocol/chatstates' }),
      ),
    );
    await directMessages.fromXmpp(
      xml('message', { from: 'zach@chat.example.org', to: `nobody@${DOMAIN}`, type: 'error' }, xml('body', {}, 'x')),
    );
    assert.deepEqual(posts, []);
    assert.deepEqual(sent, []);
  });
});

describe('direct messages from Slack', () => {
  it('replies to whoever last messaged the person, from their puppet', async () => {
    const { directMessages, sent } = setup();
    await directMessages.fromXmpp(chatTo(`alice@${DOMAIN}`, 'hi'));
    const outcome = await directMessages.fromSlack(ALICE, undefined, 'hello back', [
      { begin: 0, end: 5, jid: `alice@${DOMAIN}` },
    ]);
    assert.deepEqual(outcome, { kind: 'sent', to: 'zach@chat.example.org' });
    assert.equal(
      sent[0].toString(),
      `<message from="alice@${DOMAIN}/slackjaw" to="zach@chat.example.org" type="chat"><body>hello back</body>` +
        `<reference xmlns="urn:xmpp:reference:0" type="mention" begin="0" end="5" uri="xmpp:alice@${DOMAIN}"/></message>`,
    );
  });

  it('sends to an explicit address and keeps replying there', async () => {
    const { directMessages, sent } = setup();
    await directMessages.fromXmpp(chatTo(`alice@${DOMAIN}`, 'hi'));
    await directMessages.fromSlack(ALICE, 'ops@chat.example.org', 'one');
    await directMessages.fromSlack(ALICE, undefined, 'two');
    assert.deepEqual(
      sent.map((stanza) => stanza.attrs.to),
      ['ops@chat.example.org', 'ops@chat.example.org'],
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
    assert.deepEqual(uploads, [{ from: `alice@${DOMAIN}/slackjaw`, filename: 'notes.txt' }]);
    assert.deepEqual(
      sent.map((stanza) => stanza.toString()),
      [
        `<message from="alice@${DOMAIN}/slackjaw" to="zach@chat.example.org" type="chat"><body>${UPLOADED_URL}</body>` +
          `<x xmlns="jabber:x:oob"><url>${UPLOADED_URL}</url></x></message>`,
        `<message from="alice@${DOMAIN}/slackjaw" to="zach@chat.example.org" type="chat">` +
          '<body>film.mov (4.0 KB, too large to bridge)</body></message>',
      ],
    );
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
