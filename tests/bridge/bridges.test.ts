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
    this.calls.push(`configure ${room} ${values['muc#roomconfig_roomname']}`);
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
    await bridges.ensureBridged({ id: 'C1', name: 'general' });
    assert.equal(bridges.roomFor('C1'), `general@${MUC}`);
    assert.equal(bridges.channelFor(`general@${MUC}`), 'C1');
    assert.deepEqual(rooms.calls, [
      `join general@${MUC}`,
      `configure general@${MUC} #general`,
      `owner general@${MUC} ${OWNER}`,
      `invite general@${MUC} ${OWNER}`,
    ]);
    assert.deepEqual(state.bridges.C1, {
      room: `general@${MUC}`,
      channelName: 'general',
      managed: true,
      status: 'active',
    });
  });

  it('bridges a channel once when two events see it at the same time', async () => {
    const { bridges, rooms } = setUp();
    await Promise.all([
      bridges.ensureBridged({ id: 'C1', name: 'general' }),
      bridges.ensureBridged({ id: 'C1', name: 'general' }),
    ]);
    assert.equal(rooms.calls.filter((call) => call.startsWith('join')).length, 1);
  });

  it('never takes over a room that already exists outside the bridge', async () => {
    const { bridges, rooms } = setUp();
    rooms.existing.add(`general@${MUC}`);
    await bridges.ensureBridged({ id: 'C1', name: 'general' });
    assert.equal(bridges.roomFor('C1'), `general-c1@${MUC}`);
    assert.ok(rooms.calls.includes(`leave general@${MUC}`));
    assert.ok(!rooms.calls.includes(`configure general@${MUC} #general`));
  });

  it('skips a room it cannot enter', async () => {
    const { bridges, rooms } = setUp();
    rooms.membersOnly.add(`general@${MUC}`);
    await bridges.ensureBridged({ id: 'C1', name: 'general' });
    assert.equal(bridges.roomFor('C1'), `general-c1@${MUC}`);
  });

  it('gives a reused channel name a different room', async () => {
    const { bridges } = setUp();
    await bridges.ensureBridged({ id: 'C1', name: 'general' });
    await bridges.rename({ id: 'C1', name: 'old-general' });
    await bridges.ensureBridged({ id: 'C2', name: 'general' });
    assert.equal(bridges.roomFor('C1'), `general@${MUC}`);
    assert.equal(bridges.roomFor('C2'), `general-c2@${MUC}`);
  });

  it('renames only the room title, and only for rooms it created', async () => {
    const { bridges, rooms } = setUp();
    await bridges.adoptLegacy({ channel: 'C0', room: `locals@${MUC}` });
    await bridges.ensureBridged({ id: 'C1', name: 'general' });
    rooms.calls.length = 0;
    await bridges.rename({ id: 'C0', name: 'notify' });
    await bridges.rename({ id: 'C1', name: 'town-square' });
    assert.deepEqual(rooms.calls, [`configure general@${MUC} #town-square`]);
    assert.equal(bridges.roomFor('C1'), `general@${MUC}`);
  });

  it('stops relaying an archived channel and resumes in the same room', async () => {
    const { bridges, rooms } = setUp();
    await bridges.ensureBridged({ id: 'C1', name: 'general' });
    await bridges.deactivate('C1', 'archived');
    assert.equal(bridges.roomFor('C1'), undefined);
    assert.ok(!rooms.joined.has(`general@${MUC}`));
    await bridges.ensureBridged({ id: 'C1', name: 'general' });
    assert.equal(bridges.roomFor('C1'), `general@${MUC}`);
    assert.ok(rooms.joined.has(`general@${MUC}`));
  });

  it('keeps the existing single-channel room as an unmanaged bridge', async () => {
    const { bridges, rooms } = setUp();
    await bridges.adoptLegacy({ channel: 'C0', room: `locals@${MUC}` });
    rooms.existing.add(`locals@${MUC}`);
    await bridges.joinActiveRooms();
    await bridges.ensureBridged({ id: 'C0', name: 'notify-zach' });
    assert.equal(bridges.roomFor('C0'), `locals@${MUC}`);
    assert.deepEqual(rooms.calls, [`join locals@${MUC}`]);
  });

  it('refuses a single-channel room that disagrees with the saved bridge', async () => {
    const { bridges } = setUp();
    await bridges.ensureBridged({ id: 'C1', name: 'general' });
    await assert.rejects(bridges.adoptLegacy({ channel: 'C1', room: `locals@${MUC}` }), /does not match/);
    await assert.rejects(bridges.adoptLegacy({ channel: 'C2', room: `general@${MUC}` }), /already bridged/);
  });
});

class FakeSlack implements SlackDirectory {
  readonly joined: string[] = [];

  constructor(
    private readonly publicChannels: { id: string; name: string; isArchived?: boolean }[],
    private readonly memberOf: Map<string, { name: string; isArchived?: boolean }>,
    private readonly refuse = new Set<string>(),
  ) {}

  async listPublicChannels() {
    return this.publicChannels.map((channel) => ({
      id: channel.id,
      name: channel.name,
      isArchived: !!channel.isArchived,
      isMember: this.memberOf.has(channel.id),
    }));
  }

  async listMemberChannels() {
    return [...this.memberOf].map(([id, channel]) => ({
      id,
      name: channel.name,
      isArchived: !!channel.isArchived,
      isMember: true,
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
      new Map([['G1', { name: 'secret' }]]),
    );
    await reconcile(bridges, slack, silent);
    assert.deepEqual(slack.joined, ['C1', 'C2']);
    assert.deepEqual(bridges.activeChannels().sort(), ['C1', 'C2', 'G1']);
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
