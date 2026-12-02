import assert from 'node:assert';
import { describe, it } from 'node:test';
import { Bridges, type RoomControl } from '../../bridge/bridges.js';
import { reconcile, type SlackDirectory } from '../../bridge/reconcile.js';
import { type BridgeState, emptyState } from '../../bridge/state-store.js';
import type { JoinOutcome } from '../../bridge/xmpp-rooms.js';

const MUC = 'muc.example.org';
const OWNER = 'zach@chat.example.org';
const silent = { info: () => {}, warn: () => {}, error: () => {} };

class FakeRooms implements RoomControl {
  readonly calls: string[] = [];
  readonly existing = new Set<string>();
  readonly membersOnly = new Set<string>();
  readonly joined = new Set<string>();
  readonly settings = new Map<string, Record<string, string>>();
  readonly occupants = new Map<string, Map<string, string>>();

  async join(room: string): Promise<JoinOutcome> {
    this.calls.push(`join ${room}`);
    await Promise.resolve();
    if (this.membersOnly.has(room)) {
      return 'refused';
    }
    this.joined.add(room);
    if (this.existing.has(room)) {
      return 'joined';
    }
    this.existing.add(room);
    return 'created';
  }

  async configure(room: string, values: Record<string, string>) {
    const current = this.settings.get(room) ?? {};
    const changed = Object.entries(values).filter(([name, value]) => current[name] !== value);
    this.settings.set(room, { ...current, ...values });
    this.calls.push(
      `configure ${room}${changed.map(([name, value]) => ` ${name.replace('muc#roomconfig_', '')}=${value}`).join('')}`,
    );
    return changed.length > 0;
  }

  async grant(room: string, jid: string, affiliation: string) {
    this.calls.push(`${affiliation} ${room} ${jid}`);
  }

  occupantsIn(room: string) {
    return new Map(this.occupants.get(room) ?? []);
  }

  async grantOwner(room: string, jid: string) {
    this.calls.push(`owner ${room} ${jid}`);
  }

  async invite(room: string, jid: string) {
    this.calls.push(`invite ${room} ${jid}`);
  }

  async leave(room: string) {
    this.calls.push(`leave ${room}`);
    this.joined.delete(room);
  }
}

const setUp = (state: BridgeState = emptyState()) => {
  const rooms = new FakeRooms();
  const saves: string[] = [];
  const bridges = new Bridges(
    state,
    async (saved) => {
      saves.push(JSON.stringify(saved));
    },
    rooms,
    { mucService: MUC, roomOwners: [OWNER], logger: silent },
  );
  return { bridges, rooms, saves, state };
};

describe('Bridges', () => {
  it('creates, configures and shares a room for a newly seen channel', async () => {
    const { bridges, rooms, state } = setUp();
    await bridges.ensureBridged({ id: 'C1', name: 'general', isPrivate: true });
    assert.equal(bridges.roomFor('C1'), `general@${MUC}`);
    assert.equal(bridges.channelFor(`general@${MUC}`), 'C1');
    assert.deepEqual(rooms.calls, [
      `join general@${MUC}`,
      `configure general@${MUC} roomname=#general persistentroom=1 publicroom=0 membersonly=1 mam=1`,
      `owner general@${MUC} ${OWNER}`,
      `invite general@${MUC} ${OWNER}`,
    ]);
    assert.deepEqual(state.bridges.C1, {
      room: `general@${MUC}`,
      channelName: 'general',
      managed: true,
      status: 'active',
      isPrivate: true,
    });
  });

  it('lists the room of a public channel and opens it to everyone on the server', async () => {
    const { bridges, rooms, state } = setUp();
    await bridges.ensureBridged({ id: 'C1', name: 'general', isPrivate: false });
    assert.deepEqual(rooms.settings.get(`general@${MUC}`), {
      'muc#roomconfig_roomname': '#general',
      'muc#roomconfig_persistentroom': '1',
      'muc#roomconfig_publicroom': '1',
      'muc#roomconfig_membersonly': '0',
      mam: '1',
    });
    assert.equal(state.bridges.C1.isPrivate, false);
    assert.ok(rooms.calls.includes(`owner general@${MUC} ${OWNER}`));
  });

  it('creates the room of a channel whose visibility Slack did not report as private', async () => {
    const { bridges, rooms, state } = setUp();
    await bridges.ensureBridged({ id: 'C1', name: 'general' });
    assert.equal(rooms.settings.get(`general@${MUC}`)?.['muc#roomconfig_publicroom'], '0');
    assert.equal(rooms.settings.get(`general@${MUC}`)?.['muc#roomconfig_membersonly'], '1');
    assert.equal(state.bridges.C1.isPrivate, undefined);
  });

  it('never opens an existing room when Slack does not report the channel visibility', async () => {
    const { bridges, rooms, state } = setUp();
    await bridges.ensureBridged({ id: 'G1', name: 'secret', isPrivate: true });
    rooms.calls.length = 0;
    await bridges.ensureBridged({ id: 'G1', name: 'secret' });
    await bridges.deactivate('G1', 'archived');
    await bridges.ensureBridged({ id: 'G1', name: 'secret' });
    assert.ok(!rooms.calls.some((call) => call.includes('publicroom=1') || call.includes('membersonly=0')));
    assert.equal(state.bridges.G1.isPrivate, true);
  });

  it('opens the rooms of public channels that were bridged before visibility was recorded', async () => {
    const state = emptyState();
    state.bridges.C1 = { room: `general@${MUC}`, channelName: 'general', managed: true, status: 'active' };
    state.bridges.G1 = { room: `secret@${MUC}`, channelName: 'secret', managed: true, status: 'active' };
    const { bridges, rooms } = setUp(state);
    for (const room of [`general@${MUC}`, `secret@${MUC}`]) {
      rooms.existing.add(room);
      rooms.settings.set(room, { 'muc#roomconfig_publicroom': '0', 'muc#roomconfig_membersonly': '1', mam: '1' });
    }
    await bridges.joinActiveRooms();
    await bridges.ensureBridged({ id: 'C1', name: 'general', isPrivate: false });
    await bridges.ensureBridged({ id: 'G1', name: 'secret', isPrivate: true });
    assert.deepEqual(rooms.calls, [
      `join general@${MUC}`,
      `join secret@${MUC}`,
      `configure general@${MUC} publicroom=1 membersonly=0`,
      `configure secret@${MUC}`,
    ]);
    assert.equal(state.bridges.C1.isPrivate, false);
    assert.equal(state.bridges.G1.isPrivate, true);
  });

  it('recreates a vanished room as private while the visibility of its channel is unknown', async () => {
    const state = emptyState();
    state.bridges.C1 = { room: `general@${MUC}`, channelName: 'general', managed: true, status: 'active' };
    const { bridges, rooms } = setUp(state);
    await bridges.joinActiveRooms();
    assert.equal(rooms.settings.get(`general@${MUC}`)?.['muc#roomconfig_membersonly'], '1');
  });

  it('follows a channel made private and public again, keeping its puppets as members', async () => {
    const { bridges, rooms, state } = setUp();
    await bridges.ensureBridged({ id: 'C1', name: 'general', isPrivate: false });
    rooms.occupants.set(
      `general@${MUC}`,
      new Map([
        ['user.example.org/slackjaw', 'slack'],
        ['zach@user.example.org/slackjaw', 'Zach'],
      ]),
    );
    rooms.calls.length = 0;
    await bridges.setVisibility('C1', true);
    assert.deepEqual(rooms.calls, [
      `member general@${MUC} zach@user.example.org`,
      `configure general@${MUC} publicroom=0 membersonly=1`,
    ]);
    assert.equal(state.bridges.C1.isPrivate, true);
    assert.equal(bridges.privateRoomFor('C1'), `general@${MUC}`);
    rooms.calls.length = 0;
    await bridges.setVisibility('C1', false);
    assert.deepEqual(rooms.calls, [`configure general@${MUC} publicroom=1 membersonly=0`]);
    assert.equal(bridges.privateRoomFor('C1'), undefined);
  });

  it('records a conversion of a stopped bridge and applies it when the bridge resumes', async () => {
    const { bridges, rooms, state } = setUp();
    await bridges.ensureBridged({ id: 'C1', name: 'general', isPrivate: true });
    await bridges.deactivate('C1', 'archived');
    rooms.calls.length = 0;
    await bridges.setVisibility('C1', false);
    assert.deepEqual(rooms.calls, []);
    assert.equal(state.bridges.C1.isPrivate, false);
    await bridges.ensureBridged({ id: 'C1', name: 'general', isPrivate: false });
    assert.deepEqual(rooms.calls, [`join general@${MUC}`, `configure general@${MUC} publicroom=1 membersonly=0`]);
  });

  it('never changes the visibility of the unmanaged single-channel room', async () => {
    const { bridges, rooms, state } = setUp();
    await bridges.adoptLegacy({ channel: 'C0', room: `locals@${MUC}` });
    await bridges.ensureBridged({ id: 'C0', name: 'notify-zach', isPrivate: false });
    await bridges.setVisibility('C0', true);
    assert.deepEqual(rooms.calls, []);
    assert.equal(state.bridges.C0.isPrivate, true);
    assert.equal(bridges.privateRoomFor('C0'), undefined);
  });

  it('bridges a channel once when two events see it at the same time', async () => {
    const { bridges, rooms } = setUp();
    await Promise.all([
      bridges.ensureBridged({ id: 'C1', name: 'general', isPrivate: true }),
      bridges.ensureBridged({ id: 'C1', name: 'general', isPrivate: true }),
    ]);
    assert.equal(rooms.calls.filter((call) => call.startsWith('join')).length, 1);
  });

  it('never takes over a room that already exists outside the bridge', async () => {
    const { bridges, rooms } = setUp();
    rooms.existing.add(`general@${MUC}`);
    await bridges.ensureBridged({ id: 'C1', name: 'general', isPrivate: true });
    assert.equal(bridges.roomFor('C1'), `general-c1@${MUC}`);
    assert.ok(rooms.calls.includes(`leave general@${MUC}`));
    assert.ok(!rooms.calls.some((call) => call.startsWith(`configure general@${MUC} `)));
  });

  it('skips a room it cannot enter', async () => {
    const { bridges, rooms } = setUp();
    rooms.membersOnly.add(`general@${MUC}`);
    await bridges.ensureBridged({ id: 'C1', name: 'general', isPrivate: true });
    assert.equal(bridges.roomFor('C1'), `general-c1@${MUC}`);
  });

  it('gives a reused channel name a different room', async () => {
    const { bridges } = setUp();
    await bridges.ensureBridged({ id: 'C1', name: 'general', isPrivate: true });
    await bridges.rename({ id: 'C1', name: 'old-general' });
    await bridges.ensureBridged({ id: 'C2', name: 'general', isPrivate: true });
    assert.equal(bridges.roomFor('C1'), `general@${MUC}`);
    assert.equal(bridges.roomFor('C2'), `general-c2@${MUC}`);
  });

  it('renames only the room title, and only for rooms it created', async () => {
    const { bridges, rooms } = setUp();
    await bridges.adoptLegacy({ channel: 'C0', room: `locals@${MUC}` });
    await bridges.ensureBridged({ id: 'C1', name: 'general', isPrivate: true });
    rooms.calls.length = 0;
    await bridges.rename({ id: 'C0', name: 'notify' });
    await bridges.rename({ id: 'C1', name: 'town-square' });
    assert.deepEqual(rooms.calls, [`configure general@${MUC} roomname=#town-square`]);
    assert.equal(bridges.roomFor('C1'), `general@${MUC}`);
  });

  it('stops relaying an archived channel and resumes in the same room', async () => {
    const { bridges, rooms } = setUp();
    await bridges.ensureBridged({ id: 'C1', name: 'general', isPrivate: true });
    await bridges.deactivate('C1', 'archived');
    assert.equal(bridges.roomFor('C1'), undefined);
    assert.ok(!rooms.joined.has(`general@${MUC}`));
    await bridges.ensureBridged({ id: 'C1', name: 'general', isPrivate: true });
    assert.equal(bridges.roomFor('C1'), `general@${MUC}`);
    assert.ok(rooms.joined.has(`general@${MUC}`));
  });

  it('keeps the existing single-channel room as an unmanaged bridge', async () => {
    const { bridges, rooms } = setUp();
    await bridges.adoptLegacy({ channel: 'C0', room: `locals@${MUC}` });
    rooms.existing.add(`locals@${MUC}`);
    await bridges.joinActiveRooms();
    await bridges.ensureBridged({ id: 'C0', name: 'notify-zach', isPrivate: true });
    assert.equal(bridges.roomFor('C0'), `locals@${MUC}`);
    assert.deepEqual(rooms.calls, [`join locals@${MUC}`]);
  });

  it('refuses a single-channel room that disagrees with the saved bridge', async () => {
    const { bridges } = setUp();
    await bridges.ensureBridged({ id: 'C1', name: 'general', isPrivate: true });
    await assert.rejects(bridges.adoptLegacy({ channel: 'C1', room: `locals@${MUC}` }), /does not match/);
    await assert.rejects(bridges.adoptLegacy({ channel: 'C2', room: `general@${MUC}` }), /already bridged/);
  });
});

class FakeSlack implements SlackDirectory {
  readonly joined: string[] = [];

  constructor(
    private readonly publicChannels: { id: string; name: string; isArchived?: boolean }[],
    private readonly memberOf: Map<string, { name: string; isArchived?: boolean; isPrivate?: boolean }>,
    private readonly refuse = new Set<string>(),
  ) {}

  async listPublicChannels() {
    return this.publicChannels.map((channel) => ({
      id: channel.id,
      name: channel.name,
      isArchived: !!channel.isArchived,
      isMember: this.memberOf.has(channel.id),
      isPrivate: false,
    }));
  }

  async listMemberChannels() {
    return [...this.memberOf].map(([id, channel]) => ({
      id,
      name: channel.name,
      isArchived: !!channel.isArchived,
      isMember: true,
      isPrivate: !!channel.isPrivate,
    }));
  }

  async join(channelId: string) {
    if (this.refuse.has(channelId)) {
      throw new Error('method_not_supported_for_channel_type');
    }
    this.joined.push(channelId);
    const channel = this.publicChannels.find((candidate) => candidate.id === channelId);
    this.memberOf.set(channelId, { name: channel?.name ?? channelId });
  }
}

describe('reconcile', () => {
  it('joins and bridges every public channel, plus private channels it was invited to', async () => {
    const { bridges } = setUp();
    const slack = new FakeSlack(
      [
        { id: 'C1', name: 'general' },
        { id: 'C2', name: 'random' },
      ],
      new Map([['G1', { name: 'secret', isPrivate: true }]]),
    );
    await reconcile(bridges, slack, silent);
    assert.deepEqual(slack.joined, ['C1', 'C2']);
    assert.deepEqual(bridges.activeChannels().sort(), ['C1', 'C2', 'G1']);
    assert.equal(bridges.privateRoomFor('C1'), undefined);
    assert.equal(bridges.privateRoomFor('G1'), `secret@${MUC}`);
  });

  it('keeps going when one channel cannot be joined', async () => {
    const { bridges } = setUp();
    const slack = new FakeSlack(
      [
        { id: 'C1', name: 'shared' },
        { id: 'C2', name: 'general' },
      ],
      new Map(),
      new Set(['C1']),
    );
    await reconcile(bridges, slack, silent);
    assert.deepEqual(bridges.activeChannels(), ['C2']);
  });

  it('does not rejoin a public channel the bot was removed from', async () => {
    const state = emptyState();
    state.bridges.C1 = { room: `general@${MUC}`, channelName: 'general', managed: true, status: 'left' };
    const { bridges } = setUp(state);
    const slack = new FakeSlack([{ id: 'C1', name: 'general' }], new Map());
    await reconcile(bridges, slack, silent);
    assert.deepEqual(slack.joined, []);
    assert.equal(bridges.status('C1'), 'left');
  });

  it('hands each bridged channel, with its topic, to the next step', async () => {
    const { bridges } = setUp();
    const slack = new FakeSlack(
      [],
      new Map([
        ['G1', { name: 'secret', isPrivate: true }],
        ['C2', { name: 'old', isArchived: true }],
      ]),
    );
    const bridged: string[] = [];
    await reconcile(bridges, slack, silent, async (channel) => {
      bridged.push(channel.id);
    });
    assert.deepEqual(bridged, ['G1']);
  });

  it('catches up on archives and removals that happened while it was down', async () => {
    const state = emptyState();
    state.bridges.C1 = { room: `general@${MUC}`, channelName: 'general', managed: true, status: 'active' };
    state.bridges.G1 = { room: `secret@${MUC}`, channelName: 'secret', managed: true, status: 'active' };
    const { bridges } = setUp(state);
    const slack = new FakeSlack([], new Map([['C1', { name: 'general', isArchived: true }]]));
    await reconcile(bridges, slack, silent);
    assert.equal(bridges.status('C1'), 'archived');
    assert.equal(bridges.status('G1'), 'left');
  });
});

describe('Bridges bot hooks', () => {
  const setUpWithHooks = (state: BridgeState = emptyState()) => {
    const rooms = new FakeRooms();
    const events: string[] = [];
    const bridges = new Bridges(state, async () => {}, rooms, {
      mucService: MUC,
      roomOwners: [OWNER],
      logger: silent,
      onBridged: (channelId) => events.push(`bridged ${channelId}`),
      onMadePrivate: (channelId) => events.push(`private ${channelId}`),
    });
    return { bridges, rooms, events };
  };

  it('reports a new bridge, a resumed one and a recreated room', async () => {
    const { bridges, rooms, events } = setUpWithHooks();
    await bridges.ensureBridged({ id: 'C1', name: 'general', isPrivate: false });
    await bridges.ensureBridged({ id: 'C1', name: 'general', isPrivate: false });
    await bridges.deactivate('C1', 'archived');
    await bridges.ensureBridged({ id: 'C1', name: 'general', isPrivate: false });
    rooms.existing.clear();
    await bridges.joinActiveRooms();
    assert.deepEqual(events, ['bridged C1', 'bridged C1', 'bridged C1']);
  });

  it('reports a public channel made private, but not a first visibility reading', async () => {
    const { bridges, events } = setUpWithHooks({
      version: 1,
      bridges: {
        C1: { room: `general@${MUC}`, channelName: 'general', managed: true, status: 'active', isPrivate: false },
        C2: { room: `old@${MUC}`, channelName: 'old', managed: true, status: 'active' },
      },
    });
    await bridges.setVisibility('C1', true);
    await bridges.setVisibility('C2', true);
    await bridges.setVisibility('C1', true);
    assert.deepEqual(events, ['private C1']);
  });

  it('describes an active bridge for bot notices', async () => {
    const { bridges } = setUpWithHooks();
    await bridges.ensureBridged({ id: 'G1', name: 'secret', isPrivate: true });
    assert.deepEqual(bridges.bridgeOf('G1'), { room: `secret@${MUC}`, channelName: 'secret', isPrivate: true });
    await bridges.deactivate('G1', 'left');
    assert.equal(bridges.bridgeOf('G1'), undefined);
  });
});
