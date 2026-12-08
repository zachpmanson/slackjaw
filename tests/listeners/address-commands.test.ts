import assert from 'node:assert';
import { describe, it } from 'node:test';
import type { Element } from '@xmpp/xml';
import type { AddressCommand } from '../../bridge/address-commands.js';
import type { Bridges } from '../../bridge/bridges.js';
import { DirectMessages } from '../../bridge/direct-messages.js';
import type { XmppMention } from '../../bridge/mentions.js';
import type { RelayedMessage } from '../../bridge/message-ids.js';
import { type PuppetRooms, Puppets } from '../../bridge/puppets.js';
import type { SlackPeople } from '../../bridge/slack-people.js';
import { UserGroups } from '../../bridge/user-groups.js';
import { answerAddressCommand } from '../../listeners/commands/address-commands.js';
import commandListeners from '../../listeners/commands/index.js';
import type { RelayContext } from '../../listeners/messages/relay-to-xmpp.js';

const silent = { info: () => {}, warn: () => {}, error: () => {} };
const DOMAIN = 'user.slack.example.org';
const ROOM = 'general@muc.slack.example.org';
const BRIDGED = 'C0BRIDGED';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const UNBRIDGED = 'C0ELSEWHERE';
const BOT_DM = 'D0SLACKJAW';
const SLIPPY: AddressCommand = { command: '/slippy', address: 'slippy@chat.example.org' };
const COMMANDS: AddressCommand[] = [SLIPPY, { command: '/beltino', address: 'beltino@chat.example.org' }];

type Sent = { from: string; body: string; mentions: XmppMention[] };

class FakeRooms implements PuppetRooms {
  readonly sent: Sent[] = [];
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

  async leaveAs() {}

  async send(_room: string, from: string, body: string, mentions: XmppMention[] = []) {
    this.sent.push({ from, body, mentions });
    return `stanza-${this.sent.length}`;
  }
}

type Posted = { channel: string; text: string; username?: string; icon_url?: string };

const setUp = (xmppPeople: Record<string, string> = {}, failPosting = false) => {
  const rooms = new FakeRooms();
  const posted: Posted[] = [];
  const responses: { text: string; response_type?: string }[] = [];
  const recorded: RelayedMessage[] = [];
  const stanzas: Element[] = [];
  const events: string[] = [];
  const client = {
    users: {
      info: async ({ user }: { user: string }) => ({
        user: { name: 'zach', real_name: 'Zach', profile: { display_name: 'Zach M', image_72: 'https://x/zach.png' } },
        user_id: user,
      }),
    },
    conversations: { info: async () => ({ channel: { name: 'general' } }) },
    chat: {
      postMessage: async (message: Posted) => {
        if (failPosting) {
          throw new Error('not_in_channel');
        }
        events.push(`slack ${message.channel}`);
        posted.push(message);
        return { ok: true, ts: '1700000000.000100' };
      },
    },
  };
  const relay: RelayContext = {
    bridges: { roomFor: (channel: string) => (channel === BRIDGED ? ROOM : undefined) } as unknown as Bridges,
    puppets: new Puppets(rooms, DOMAIN, silent),
    messageIds: {
      record: async (message) => {
        recorded.push(message);
      },
      bySlack: () => undefined,
      forgetSlack: async () => {},
    },
    own: { userId: 'U0SLACKJAW' },
    mentions: {
      peopleIn: () => Object.values(xmppPeople),
      peopleByNickIn: (room) => new Map(room === ROOM ? Object.entries(xmppPeople) : []),
      userGroups: new UserGroups(async () => [], silent),
      dates: { timeZone: 'UTC', now: () => new Date(0) },
    },
    files: { maxBytes: 1024, upload: async () => 'https://upload.example.org/file' },
    componentDomain: DOMAIN,
  };
  const directMessages = new DirectMessages({
    domain: DOMAIN,
    allowedDomains: new Set(['chat.example.org']),
    people: {} as Pick<SlackPeople, 'find'>,
    partners: { partnerOf: () => undefined, remember: async () => {} },
    slack: { openDm: async () => BOT_DM },
    toSlack: {
      relay: async () => assert.fail('relayed to Slack'),
      retract: async () => assert.fail('retracted in Slack'),
      react: async () => assert.fail('reacted in Slack'),
    },
    messageIds: { record: async () => {}, bySlack: () => undefined },
    xmpp: {
      send: async (stanza) => {
        events.push('xmpp');
        stanzas.push(stanza);
      },
    },
    fileSharing: {
      maxBytes: 1024,
      download: async () => assert.fail('downloaded'),
      upload: async () => assert.fail('uploaded'),
    },
    logger: silent,
  });
  const context = {
    relay,
    directMessages,
    openDm: async () => BOT_DM,
    allowedDomains: new Set(['chat.example.org']),
  };
  const run = async (channel: string, text: string, target = SLIPPY) => {
    const acked: number[] = [];
    const handler = answerAddressCommand(target, context);
    await handler({
      command: { command: target.command, text, channel_id: channel, user_id: 'U1', user_name: 'zach' },
      ack: async () => {
        acked.push(posted.length + stanzas.length + rooms.sent.length);
      },
      respond: async (response: { text: string; response_type?: string }) => {
        responses.push(response);
      },
      client,
      logger: silent,
    } as unknown as Parameters<typeof handler>[0]);
    return acked;
  };
  return { rooms, posted, responses, recorded, stanzas, events, run };
};

describe('address command registration', () => {
  it('registers one handler per configured command', () => {
    const registered: string[] = [];
    const app = { command: (name: string) => registered.push(name) };
    commandListeners.register(app as never, COMMANDS, {} as never);
    assert.deepEqual(registered, ['/slippy', '/beltino']);
  });

  it('registers nothing without configured commands', () => {
    const registered: string[] = [];
    commandListeners.register({ command: (name: string) => registered.push(name) } as never, [], {} as never);
    assert.deepEqual(registered, []);
  });
});

describe('address commands in a bridged channel', () => {
  it('acknowledges before doing any work', async () => {
    const { run } = setUp();
    assert.deepEqual(await run(BRIDGED, 'hi'), [0]);
  });

  it("posts the text as the person and relays it from their puppet, addressed to the command's address", async () => {
    const { run, posted, rooms, recorded, responses } = setUp();
    await run(BRIDGED, 'hi there');
    assert.deepEqual(posted, [
      { channel: BRIDGED, text: 'slippy: hi there', username: 'Zach M', icon_url: 'https://x/zach.png' },
    ]);
    assert.deepEqual(rooms.sent, [
      {
        from: `zach@${DOMAIN}/slackjaw`,
        body: 'slippy: hi there',
        mentions: [{ begin: 0, end: 6, jid: 'slippy@chat.example.org' }],
      },
    ]);
    assert.deepEqual(recorded, [
      {
        room: ROOM,
        stanzaId: 'stanza-1',
        originId: recorded[0]?.originId,
        channel: BRIDGED,
        ts: '1700000000.000100',
        author: { user: 'U1' },
      },
    ]);
    assert.match(recorded[0]?.originId ?? '', UUID);
    assert.deepEqual(responses, []);
  });

  it('addresses the address by its nick in the room when it is there', async () => {
    const { run, rooms } = setUp({ 'Slippy the Bot': 'slippy@chat.example.org', fox: 'fox@chat.example.org' });
    await run(BRIDGED, 'ask @fox');
    assert.deepEqual(rooms.sent[0], {
      from: `zach@${DOMAIN}/slackjaw`,
      body: 'Slippy the Bot: ask @fox',
      mentions: [
        { begin: 0, end: 14, jid: 'slippy@chat.example.org' },
        { begin: 20, end: 24, jid: 'fox@chat.example.org' },
      ],
    });
  });

  it('explains the command when given no text', async () => {
    const { run, posted, rooms, responses } = setUp({ Slippy: 'slippy@chat.example.org' });
    await run(BRIDGED, '  ');
    assert.deepEqual(posted, []);
    assert.deepEqual(rooms.sent, []);
    assert.equal(responses[0]?.response_type, 'ephemeral');
    assert.match(responses[0]?.text ?? '', /sends a message to slippy@chat\.example\.org/);
    assert.match(responses[0]?.text ?? '', /room general@muc\.slack\.example\.org.*is in that room as Slippy/);
  });

  it("says when the address isn't in the room", async () => {
    const { run, responses } = setUp();
    await run(BRIDGED, '');
    assert.match(responses[0]?.text ?? '', /isn't in that room right now/);
  });

  it('tells the person when it could not send', async () => {
    const { run, responses } = setUp({}, true);
    await run(BRIDGED, 'hi');
    assert.deepEqual(responses, [
      { response_type: 'ephemeral', text: "I couldn't send that to slippy@chat.example.org." },
    ]);
  });
});

describe('address commands outside bridged channels', () => {
  it("sends a direct message from the person's puppet, showing it in their DM with slackjaw first", async () => {
    const { run, posted, stanzas, responses, events, rooms } = setUp();
    await run(BOT_DM, 'what is *up*');
    assert.deepEqual(events, [`slack ${BOT_DM}`, 'xmpp']);
    assert.deepEqual(posted, [
      {
        channel: BOT_DM,
        text: 'slippy@chat.example.org: what is *up*',
        username: 'Zach M',
        icon_url: 'https://x/zach.png',
      },
    ]);
    assert.equal(stanzas[0]?.attrs.type, 'chat');
    assert.equal(stanzas[0]?.attrs.from, `zach@${DOMAIN}/slackjaw`);
    assert.equal(stanzas[0]?.attrs.to, 'slippy@chat.example.org');
    assert.equal(stanzas[0]?.getChildText('body'), 'what is *up*');
    assert.deepEqual(responses, []);
    assert.deepEqual(rooms.sent, []);
  });

  it('says where the reply will appear when used in a channel that is not bridged', async () => {
    const { run, stanzas, responses } = setUp();
    await run(UNBRIDGED, 'hi');
    assert.equal(stanzas.length, 1);
    assert.deepEqual(responses, [
      {
        response_type: 'ephemeral',
        text: "This channel isn't bridged to XMPP, so I sent that to slippy@chat.example.org as a direct message. The reply will appear in your direct messages with <@U0SLACKJAW>.",
      },
    ]);
  });

  it('explains the command as a direct message when given no text', async () => {
    const { run, stanzas, responses } = setUp();
    await run(UNBRIDGED, '');
    assert.equal(stanzas.length, 0);
    assert.match(responses[0]?.text ?? '', /isn't bridged to XMPP, so it goes as a direct message/);
  });

  it('refuses an address outside the direct message domains', async () => {
    const { run, stanzas, posted, responses } = setUp();
    await run(BOT_DM, 'hi', { command: '/evil', address: 'evil@elsewhere.org' });
    assert.equal(stanzas.length, 0);
    assert.equal(posted.length, 0);
    assert.match(responses[0]?.text ?? '', /I can't message evil@elsewhere\.org/);
  });
});
