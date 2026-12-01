import assert from 'node:assert';
import { describe, it } from 'node:test';
import type { XmppMention } from '../../bridge/mentions.js';
import { type PuppetRooms, Puppets, puppetLocalpart, puppetNick } from '../../bridge/puppets.js';
import type { JoinOutcome } from '../../bridge/xmpp-rooms.js';

const DOMAIN = 'user.slack.example.org';
const ROOM = 'general@muc.slack.example.org';
const silent = { info: () => {}, warn: () => {}, error: () => {} };

class FakeRooms implements PuppetRooms {
  readonly calls: string[] = [];
  readonly present = new Map<string, string>();
  readonly taken = new Set<string>();
  refuse = false;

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

  async grant(_room: string, jid: string, affiliation: string) {
    this.calls.push(`grant ${affiliation} ${jid}`);
  }

  async joinAs(room: string, jid: string, nick: string, photoHash?: string): Promise<JoinOutcome> {
    this.calls.push(`join ${jid} as ${nick}${photoHash ? ` with photo ${photoHash}` : ''}`);
    await Promise.resolve();
    if (this.refuse) {
      return 'refused';
    }
    this.present.set(`${room} ${jid}`, this.taken.has(nick) ? `${nick}_` : nick);
    return 'joined';
  }

  async leaveAs(room: string, jid: string) {
    if (this.present.delete(`${room} ${jid}`)) {
      this.calls.push(`leave ${jid}`);
    }
  }

  async send(_room: string, from: string, body: string, mentions: XmppMention[] = []) {
    this.calls.push(`send ${from}: ${body}${mentions.map((mention) => ` [${mention.jid}]`).join('')}`);
    return `stanza-${this.calls.length}`;
  }

  async sendFile(_room: string, from: string, url: string) {
    this.calls.push(`file ${from}: ${url}`);
    return `stanza-${this.calls.length}`;
  }

  async react(_room: string, from: string, messageId: string, reactions: string[]) {
    this.calls.push(`react ${from} to ${messageId}: ${reactions.join(' ')}`);
  }
}

describe('puppet names', () => {
  it('uses the Slack username as the address', () => {
    assert.equal(puppetLocalpart({ userId: 'U1', username: 'zach.manson' }), 'zach.manson');
  });

  it('falls back to the user ID for usernames that are not valid addresses', () => {
    assert.equal(puppetLocalpart({ userId: 'U0ABC', username: 'zach manson' }), 'u0abc');
    assert.equal(puppetLocalpart({ userId: 'U0ABC' }), 'u0abc');
  });

  it('uses the display name as the nick, then the username', () => {
    assert.equal(puppetNick({ userId: 'U1', username: 'zach', displayName: ' Zach M ' }), 'Zach M');
    assert.equal(puppetNick({ userId: 'U1', username: 'zach', displayName: '' }), 'zach');
  });
});

describe('Puppets', () => {
  const zach = { userId: 'U1', username: 'zach', displayName: 'Zach' };

  it('gives the ID the room gave the message', async () => {
    const puppets = new Puppets(new FakeRooms(), DOMAIN, silent);
    assert.equal(await puppets.speak(ROOM, zach, 'hi'), 'stanza-3');
  });

  it('makes a sender a member and joins them the first time they speak', async () => {
    const rooms = new FakeRooms();
    const puppets = new Puppets(rooms, DOMAIN, silent);
    await puppets.speak(ROOM, zach, 'hi');
    await puppets.speak(ROOM, zach, 'again');
    assert.deepEqual(rooms.calls, [
      `grant member zach@${DOMAIN}`,
      `join zach@${DOMAIN}/slackjaw as Zach`,
      `send zach@${DOMAIN}/slackjaw: hi`,
      `send zach@${DOMAIN}/slackjaw: again`,
    ]);
  });

  it('takes a person out of a room and away from its members, then lets them back in when they speak', async () => {
    const rooms = new FakeRooms();
    const puppets = new Puppets(rooms, DOMAIN, silent);
    await puppets.speak(ROOM, zach, 'hi');
    rooms.calls.length = 0;
    await puppets.removeFrom(ROOM, zach);
    assert.deepEqual(rooms.calls, [`leave zach@${DOMAIN}/slackjaw`, `grant none zach@${DOMAIN}`]);
    rooms.calls.length = 0;
    await puppets.speak(ROOM, zach, 'back');
    assert.deepEqual(rooms.calls, [
      `grant member zach@${DOMAIN}`,
      `join zach@${DOMAIN}/slackjaw as Zach`,
      `send zach@${DOMAIN}/slackjaw: back`,
    ]);
  });

  it('revokes membership of a person who never spoke since the bridge started', async () => {
    const rooms = new FakeRooms();
    const puppets = new Puppets(rooms, DOMAIN, silent);
    await puppets.removeFrom(ROOM, zach);
    assert.deepEqual(rooms.calls, [`grant none zach@${DOMAIN}`]);
  });

  it('joins once when a sender posts twice at the same time', async () => {
    const rooms = new FakeRooms();
    const puppets = new Puppets(rooms, DOMAIN, silent);
    await Promise.all([puppets.speak(ROOM, zach, 'one'), puppets.speak(ROOM, zach, 'two')]);
    assert.equal(rooms.calls.filter((call) => call.startsWith('join')).length, 1);
    assert.deepEqual(
      rooms.calls.filter((call) => call.startsWith('send')),
      [`send zach@${DOMAIN}/slackjaw: one`, `send zach@${DOMAIN}/slackjaw: two`],
    );
  });

  it('shares a file as the sender, in order with their messages', async () => {
    const rooms = new FakeRooms();
    const puppets = new Puppets(rooms, DOMAIN, silent);
    await Promise.all([
      puppets.speak(ROOM, zach, 'look'),
      puppets.shareFile(ROOM, zach, 'https://up.example.org/a.png'),
    ]);
    assert.deepEqual(rooms.calls, [
      `grant member zach@${DOMAIN}`,
      `join zach@${DOMAIN}/slackjaw as Zach`,
      `send zach@${DOMAIN}/slackjaw: look`,
      `file zach@${DOMAIN}/slackjaw: https://up.example.org/a.png`,
    ]);
    assert.equal(puppets.slackUserFor(`zach@${DOMAIN}`), 'U1');
  });

  it('changes nick when the Slack display name changes', async () => {
    const rooms = new FakeRooms();
    const puppets = new Puppets(rooms, DOMAIN, silent);
    await puppets.speak(ROOM, zach, 'hi');
    await puppets.speak(ROOM, { ...zach, displayName: 'Zachary' }, 'renamed');
    assert.ok(rooms.calls.includes(`join zach@${DOMAIN}/slackjaw as Zachary`));
    assert.equal(rooms.calls.filter((call) => call.startsWith('grant')).length, 1);
  });

  it('rejoins after the room dropped the sender', async () => {
    const rooms = new FakeRooms();
    const puppets = new Puppets(rooms, DOMAIN, silent);
    await puppets.speak(ROOM, zach, 'hi');
    rooms.present.clear();
    await puppets.speak(ROOM, zach, 'back');
    assert.equal(rooms.calls.filter((call) => call.startsWith('join')).length, 2);
  });

  it('does not send when the room refuses the sender', async () => {
    const rooms = new FakeRooms();
    rooms.refuse = true;
    const puppets = new Puppets(rooms, DOMAIN, silent);
    await assert.rejects(puppets.speak(ROOM, zach, 'hi'), /refused/);
    assert.ok(!rooms.calls.some((call) => call.startsWith('send')));
  });

  it('passes mention references through with the message', async () => {
    const rooms = new FakeRooms();
    const puppets = new Puppets(rooms, DOMAIN, silent);
    await puppets.speak(ROOM, zach, 'hi @Bob', [{ begin: 3, end: 7, jid: `bob@${DOMAIN}` }]);
    assert.ok(rooms.calls.includes(`send zach@${DOMAIN}/slackjaw: hi @Bob [bob@${DOMAIN}]`));
  });

  it('knows which nick in a room belongs to which Slack person, including taken nicks', async () => {
    const rooms = new FakeRooms();
    rooms.taken.add('Alice');
    const puppets = new Puppets(rooms, DOMAIN, silent);
    const alice = { userId: 'U2', username: 'alice', displayName: 'Alice' };
    await puppets.speak(ROOM, zach, 'hi');
    await puppets.speak(ROOM, alice, 'hello');
    const users = puppets.slackUsersIn(ROOM);
    assert.deepEqual(
      [...users.byNick],
      [
        ['Zach', 'U1'],
        ['Alice_', 'U2'],
      ],
    );
    assert.equal(users.byJid.get(`alice@${DOMAIN}`), 'U2');
    assert.equal(puppets.nickIn(ROOM, alice), 'Alice_');
    assert.equal(puppets.nickIn('other@muc.slack.example.org', alice), 'Alice');
  });

  it('lists the addresses of the given Slack people who are in a room', async () => {
    const puppets = new Puppets(new FakeRooms(), DOMAIN, silent);
    await puppets.speak(ROOM, zach, 'hi');
    await puppets.speak(ROOM, { userId: 'U2', username: 'alice' }, 'hello');
    await puppets.speak('other@muc.slack.example.org', { userId: 'U3', username: 'bob' }, 'hey');
    assert.deepEqual(puppets.addressesOfSlackUsersIn(ROOM, ['U2', 'U3', 'U9']), [`alice@${DOMAIN}`]);
  });

  it('joins a sender before they react, in order with what they say', async () => {
    const rooms = new FakeRooms();
    const puppets = new Puppets(rooms, DOMAIN, silent);
    await Promise.all([puppets.react(ROOM, zach, 'room-1', ['🎉']), puppets.speak(ROOM, zach, 'hi')]);
    assert.deepEqual(rooms.calls, [
      `grant member zach@${DOMAIN}`,
      `join zach@${DOMAIN}/slackjaw as Zach`,
      `react zach@${DOMAIN}/slackjaw to room-1: 🎉`,
      `send zach@${DOMAIN}/slackjaw: hi`,
    ]);
    assert.equal(puppets.slackUserFor(`zach@${DOMAIN}`), 'U1');
  });

  it('knows which Slack person is behind a puppet address', async () => {
    const puppets = new Puppets(new FakeRooms(), DOMAIN, silent);
    await puppets.speak(ROOM, zach, 'hi');
    assert.equal(puppets.slackUserFor(`zach@${DOMAIN}`), 'U1');
    assert.equal(puppets.slackUserFor(`Zach@${DOMAIN}/slackjaw`), 'U1');
    assert.equal(puppets.slackUserFor(`alice@${DOMAIN}`), undefined);
  });
});

describe('Puppets avatars', () => {
  const zach = { userId: 'U1', username: 'zach', displayName: 'Zach' };
  const settle = () => new Promise((resolve) => setImmediate(resolve));

  it('updates the presence once the avatar is known, then joins with it', async () => {
    const rooms = new FakeRooms();
    let release: (hash: string) => void = () => {};
    const hash = new Promise<string>((resolve) => {
      release = resolve;
    });
    const puppets = new Puppets(rooms, DOMAIN, silent, () => hash);
    await puppets.speak(ROOM, zach, 'hi');
    release('abc');
    await settle();
    await puppets.speak('other@muc.slack.example.org', zach, 'elsewhere');
    await puppets.speak(ROOM, zach, 'again');
    assert.deepEqual(
      rooms.calls.filter((call) => call.startsWith('join')),
      [
        `join zach@${DOMAIN}/slackjaw as Zach`,
        `join zach@${DOMAIN}/slackjaw as Zach with photo abc`,
        `join zach@${DOMAIN}/slackjaw as Zach with photo abc`,
      ],
    );
  });

  it('updates the presence in every room the puppet is in when the picture changes', async () => {
    const rooms = new FakeRooms();
    let current = 'abc';
    const puppets = new Puppets(rooms, DOMAIN, silent, async () => current);
    await puppets.speak(ROOM, zach, 'hi');
    await puppets.speak('other@muc.slack.example.org', zach, 'hi');
    await settle();
    rooms.calls.length = 0;
    current = 'def';
    await puppets.speak(ROOM, zach, 'new picture');
    await settle();
    await settle();
    assert.equal(rooms.calls.filter((call) => call.endsWith('with photo def')).length, 2);
  });

  it('keeps relaying when the avatar lookup fails', async () => {
    const rooms = new FakeRooms();
    const puppets = new Puppets(rooms, DOMAIN, silent, async () => {
      throw new Error('Slack is down');
    });
    await puppets.speak(ROOM, zach, 'hi');
    await settle();
    assert.ok(rooms.calls.includes(`send zach@${DOMAIN}/slackjaw: hi`));
  });
});

describe('bot puppets', () => {
  const github = { userId: 'B0GITHUB', botId: 'B0GITHUB', displayName: 'GitHub' };

  it('gives each bot its own address from its bot ID, so renames keep the address', () => {
    assert.equal(puppetLocalpart(github), 'bot-b0github');
    assert.equal(puppetLocalpart({ ...github, displayName: 'GitHub Enterprise' }), 'bot-b0github');
    assert.equal(puppetNick(github), 'GitHub');
  });

  it('speaks as the bot under its name, without passing for a Slack person', async () => {
    const rooms = new FakeRooms();
    const puppets = new Puppets(rooms, DOMAIN, silent);
    await puppets.speak(ROOM, github, 'PR opened');
    assert.deepEqual(rooms.calls, [
      `grant member bot-b0github@${DOMAIN}`,
      `join bot-b0github@${DOMAIN}/slackjaw as GitHub`,
      `send bot-b0github@${DOMAIN}/slackjaw: PR opened`,
    ]);
    assert.equal(puppets.slackUserFor(`bot-b0github@${DOMAIN}`), undefined);
    assert.equal(puppets.slackUsersIn(ROOM).byNick.size, 0);
    assert.deepEqual(puppets.slackBotFor(`bot-b0github@${DOMAIN}/slackjaw`), github);
  });
});
