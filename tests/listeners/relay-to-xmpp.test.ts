import assert from 'node:assert';
import { describe, it } from 'node:test';
import type { Bridges } from '../../bridge/bridges.js';
import type { RelayedMessage } from '../../bridge/message-ids.js';
import type { Puppets } from '../../bridge/puppets.js';
import { relayToXmpp } from '../../listeners/messages/relay-to-xmpp.js';

const ROOM = 'general@muc.example.org';
const silent = { info: () => {}, warn: () => {}, error: () => {} };

const relay = (stanzaId: string | undefined) => {
  const recorded: RelayedMessage[] = [];
  const bridges = { roomFor: (channel: string) => (channel === 'C1' ? ROOM : undefined) } as unknown as Bridges;
  const puppets = { speak: async () => stanzaId } as unknown as Puppets;
  const listener = relayToXmpp(bridges, puppets, {
    record: async (message) => {
      recorded.push(message);
    },
  });
  const client = { users: { info: async () => ({ user: { name: 'zach', profile: {} } }) } };
  const send = (message: Record<string, unknown>) =>
    listener({ message, client, logger: silent } as unknown as Parameters<typeof listener>[0]);
  return { recorded, send };
};

describe('relayToXmpp', () => {
  it('records the Slack message with the ID the room gave it', async () => {
    const { recorded, send } = relay('room-1');
    await send({ channel: 'C1', user: 'U1', text: 'hi', ts: '1700000000.000200' });
    assert.deepEqual(recorded, [{ room: ROOM, stanzaId: 'room-1', channel: 'C1', ts: '1700000000.000200' }]);
  });

  it('records the thread of a reply also sent to the channel', async () => {
    const { recorded, send } = relay('room-2');
    await send({
      channel: 'C1',
      user: 'U1',
      text: 'hi',
      subtype: 'thread_broadcast',
      ts: '1700000000.000300',
      thread_ts: '1700000000.000100',
    });
    assert.equal(recorded[0]?.threadTs, '1700000000.000100');
  });

  it('records nothing when the room gave the message no ID', async () => {
    const { recorded, send } = relay(undefined);
    await send({ channel: 'C1', user: 'U1', text: 'hi', ts: '1700000000.000400' });
    assert.deepEqual(recorded, []);
  });
});
