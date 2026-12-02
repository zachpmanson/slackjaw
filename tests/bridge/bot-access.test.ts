import assert from 'node:assert';
import { describe, it } from 'node:test';
import { BotAccess, type BotBridges, type BotRooms } from '../../bridge/bot-access.js';
import { type BotState, emptyBotState } from '../../bridge/bot-store.js';
import type { ActiveBridge } from '../../bridge/bridges.js';
import type { RoomAffiliation } from '../../bridge/muc-stanzas.js';

const PINGBOT = 'pingbot@chat.example.org';
const OTHER = 'other@chat.example.org';
const GENERAL = 'general@muc.example.org';
const SECRET = 'secret@muc.example.org';
const RANDOM = 'random@muc.example.org';
const silent = { info: () => {}, warn: () => {}, error: () => {} };

class FakeRooms implements BotRooms {
  readonly calls: string[] = [];
  readonly affiliations = new Map<string, Map<string, RoomAffiliation>>();
  readonly unreadable = new Set<string>();

  async affiliationsIn(room: string) {
    if (this.unreadable.has(room)) throw new Error('forbidden');
    return new Map(this.affiliations.get(room) ?? []);
  }

  async grant(room: string, jid: string, affiliation: 'owner' | 'member' | 'none') {
    this.calls.push(`${affiliation} ${room} ${jid}`);
    const roomAffiliations = this.affiliations.get(room) ?? new Map();
    if (affiliation === 'none') roomAffiliations.delete(jid);
    else roomAffiliations.set(jid, affiliation);
    this.affiliations.set(room, roomAffiliations);
  }

  async inviteThroughRoom(room: string, jid: string, reason: string) {
    this.calls.push(`invite ${room} ${jid} (${reason})`);
  }

  set(room: string, jid: string, affiliation: RoomAffiliation) {
    const roomAffiliations = this.affiliations.get(room) ?? new Map();
    roomAffiliations.set(jid, affiliation);
    this.affiliations.set(room, roomAffiliations);
  }
}

class FakeBridges implements BotBridges {
  readonly active = new Map<string, ActiveBridge>([
    ['C0GENERAL', { room: GENERAL, channelName: 'general', isPrivate: false }],
    ['G0SECRET', { room: SECRET, channelName: 'secret', isPrivate: true }],
  ]);

  bridgeOf(channelId: string) {
    return this.active.get(channelId);
  }

  activeChannels() {
    return [...this.active.keys()];
  }
}

const setUp = (state: BotState = emptyBotState()) => {
  const rooms = new FakeRooms();
  const bridges = new FakeBridges();
  const notices: string[] = [];
  const saves: BotState[] = [];
  const access = new BotAccess(state, {
    rooms,
    bridges,
    save: async (saved) => {
      saves.push(structuredClone(saved));
    },
    notify: async (channel, text) => {
      notices.push(`${channel}: ${text}`);
    },
    logger: silent,
  });
  return { access, rooms, bridges, notices, saves, state };
};

describe('BotAccess', () => {
  it('makes a bot a member of every bridged room, invites it once and tells private channels', async () => {
    const { access, rooms, notices, state } = setUp();
    await access.setScope(PINGBOT, 'all', true);
    assert.deepEqual(rooms.calls, [
      `member ${GENERAL} ${PINGBOT}`,
      `invite ${GENERAL} ${PINGBOT} (slackjaw gave you access to Slack #general)`,
      `member ${SECRET} ${PINGBOT}`,
      `invite ${SECRET} ${PINGBOT} (slackjaw gave you access to Slack #secret)`,
    ]);
    assert.deepEqual(notices, [`G0SECRET: ${PINGBOT} can now read this channel through the XMPP bridge.`]);
    assert.deepEqual(state.bots[PINGBOT], {
      scope: 'all',
      createdBySlackjaw: true,
      fromConfig: false,
      rooms: {
        [GENERAL]: { channel: 'C0GENERAL', granted: true },
        [SECRET]: { channel: 'G0SECRET', granted: true },
      },
    });

    rooms.calls.length = 0;
    notices.length = 0;
    await access.sync();
    assert.deepEqual(rooms.calls, []);
    assert.deepEqual(notices, []);
  });

  it('leaves an equal or higher affiliation alone and records that slackjaw did not grant it', async () => {
    const { access, rooms, state } = setUp();
    rooms.set(GENERAL, PINGBOT, 'owner');
    rooms.set(SECRET, PINGBOT, 'member');
    await access.setScope(PINGBOT, 'all');
    assert.deepEqual(rooms.calls, [
      `invite ${GENERAL} ${PINGBOT} (slackjaw gave you access to Slack #general)`,
      `invite ${SECRET} ${PINGBOT} (slackjaw gave you access to Slack #secret)`,
    ]);
    assert.deepEqual(state.bots[PINGBOT].rooms, {
      [GENERAL]: { channel: 'C0GENERAL', granted: false },
      [SECRET]: { channel: 'G0SECRET', granted: false },
    });
  });

  it('does not let a banned bot back in', async () => {
    const { access, rooms, state } = setUp();
    rooms.set(SECRET, PINGBOT, 'outcast');
    await access.setScope(PINGBOT, ['G0SECRET']);
    assert.deepEqual(rooms.calls, []);
    assert.deepEqual(state.bots[PINGBOT].rooms, {});
  });

  it('revokes only the memberships slackjaw granted, and drops an account it did not create', async () => {
    const { access, rooms, notices, state } = setUp();
    rooms.set(GENERAL, PINGBOT, 'member');
    await access.setScope(PINGBOT, 'all');
    rooms.calls.length = 0;
    notices.length = 0;
    await access.remove(PINGBOT);
    assert.deepEqual(rooms.calls, [`none ${SECRET} ${PINGBOT}`]);
    assert.deepEqual(notices, [`G0SECRET: ${PINGBOT} can no longer read this channel through the XMPP bridge.`]);
    assert.equal(state.bots[PINGBOT], undefined);
    assert.equal(rooms.affiliations.get(GENERAL)?.get(PINGBOT), 'member');
  });

  it('does not demote a bot someone promoted after slackjaw made it a member', async () => {
    const { access, rooms } = setUp();
    await access.setScope(PINGBOT, ['C0GENERAL']);
    rooms.set(GENERAL, PINGBOT, 'admin');
    rooms.calls.length = 0;
    await access.remove(PINGBOT);
    assert.deepEqual(rooms.calls, []);
    assert.equal(rooms.affiliations.get(GENERAL)?.get(PINGBOT), 'admin');
  });

  it('keeps an account slackjaw created on the list after its access is removed', async () => {
    const { access } = setUp();
    await access.setScope(PINGBOT, 'all', true);
    await access.remove(PINGBOT);
    assert.deepEqual(access.get(PINGBOT), {
      jid: PINGBOT,
      scope: [],
      createdBySlackjaw: true,
      fromConfig: false,
      rooms: [],
    });
    await access.forget(PINGBOT);
    assert.equal(access.get(PINGBOT), undefined);
  });

  it('moves a bot between channels, revoking what is no longer covered', async () => {
    const { access, rooms, notices } = setUp();
    await access.setScope(PINGBOT, ['G0SECRET']);
    rooms.calls.length = 0;
    notices.length = 0;
    await access.setScope(PINGBOT, ['C0GENERAL']);
    assert.deepEqual(rooms.calls, [
      `none ${SECRET} ${PINGBOT}`,
      `member ${GENERAL} ${PINGBOT}`,
      `invite ${GENERAL} ${PINGBOT} (slackjaw gave you access to Slack #general)`,
    ]);
    assert.deepEqual(notices, [`G0SECRET: ${PINGBOT} can no longer read this channel through the XMPP bridge.`]);
  });

  it('adds one channel to a bot, or says it already has it', async () => {
    const { access, state } = setUp();
    assert.equal(await access.addChannel(PINGBOT, 'G0SECRET'), 'added');
    assert.equal(await access.addChannel(PINGBOT, 'C0GENERAL'), 'added');
    assert.deepEqual(state.bots[PINGBOT].scope, ['C0GENERAL', 'G0SECRET']);
    assert.equal(await access.addChannel(PINGBOT, 'G0SECRET'), 'already');
    await access.setScope(OTHER, 'all');
    assert.equal(await access.addChannel(OTHER, 'G0SECRET'), 'already');
  });

  it('lets bots into a new bridge, covering all-channel bots and those listing it', async () => {
    const { access, bridges, rooms } = setUp();
    await access.setScope(PINGBOT, 'all');
    await access.setScope(OTHER, ['C0RANDOM']);
    rooms.calls.length = 0;
    bridges.active.set('C0RANDOM', { room: RANDOM, channelName: 'random', isPrivate: false });
    await access.bridged('C0RANDOM');
    assert.deepEqual(rooms.calls, [
      `member ${RANDOM} ${PINGBOT}`,
      `invite ${RANDOM} ${PINGBOT} (slackjaw gave you access to Slack #random)`,
      `member ${RANDOM} ${OTHER}`,
      `invite ${RANDOM} ${OTHER} (slackjaw gave you access to Slack #random)`,
    ]);
  });

  it('grants again in a room that lost its affiliations, without inviting again', async () => {
    const { access, rooms } = setUp();
    await access.setScope(PINGBOT, ['C0GENERAL']);
    rooms.affiliations.clear();
    rooms.calls.length = 0;
    await access.bridged('C0GENERAL');
    assert.deepEqual(rooms.calls, [`member ${GENERAL} ${PINGBOT}`]);
  });

  it('keeps a grant it could not revoke, to retry on the next sync', async () => {
    const { access, rooms, state } = setUp();
    await access.setScope(PINGBOT, ['G0SECRET'], true);
    rooms.unreadable.add(SECRET);
    await access.remove(PINGBOT);
    assert.deepEqual(Object.keys(state.bots[PINGBOT].rooms), [SECRET]);
    rooms.unreadable.clear();
    await access.sync();
    assert.deepEqual(state.bots[PINGBOT].rooms, {});
  });

  it('seeds bots from XMPP_ROOM_MEMBERS and revokes those taken out of it', async () => {
    const { access, rooms, state } = setUp();
    await access.seed([PINGBOT]);
    await access.sync();
    assert.equal(state.bots[PINGBOT].fromConfig, true);
    assert.deepEqual(Object.keys(state.bots[PINGBOT].rooms).sort(), [GENERAL, SECRET]);
    rooms.calls.length = 0;
    await access.seed([]);
    await access.sync();
    assert.deepEqual(rooms.calls, [`none ${GENERAL} ${PINGBOT}`, `none ${SECRET} ${PINGBOT}`]);
    assert.equal(state.bots[PINGBOT], undefined);
  });

  it('tells a channel made private which bots can read it', async () => {
    const { access, bridges, notices } = setUp();
    await access.setScope(PINGBOT, ['C0GENERAL']);
    bridges.active.set('C0GENERAL', { room: GENERAL, channelName: 'general', isPrivate: true });
    await access.madePrivate('C0GENERAL');
    assert.deepEqual(notices, [`C0GENERAL: ${PINGBOT} can read this channel through the XMPP bridge.`]);
  });

  it('lists bots in address order', async () => {
    const { access } = setUp();
    await access.setScope(PINGBOT, ['C0GENERAL']);
    await access.setScope(OTHER, 'all');
    assert.deepEqual(
      access.list().map((bot) => bot.jid),
      [OTHER, PINGBOT],
    );
  });
});
