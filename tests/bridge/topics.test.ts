import assert from 'node:assert';
import { describe, it } from 'node:test';
import { type ChannelTopic, SLACK_TOPIC_LIMIT, slackTopicFor, Topics } from '../../bridge/topics.js';

const MANAGED = 'general@muc.example.org';
const LEGACY = 'legacy@muc.example.org';
const silent = { info: () => {}, warn: () => {}, error: () => {} };

const setUp = (slackTopic: ChannelTopic = {}, roomSubject: string | undefined = '') => {
  const calls: string[] = [];
  const subjects = new Map<string, string | undefined>([
    [MANAGED, roomSubject],
    [LEGACY, roomSubject],
  ]);
  const topics = new Topics({
    bridges: {
      channelFor: (room) => ({ [MANAGED]: 'C1', [LEGACY]: 'C2' })[room],
      roomFor: (channel) => ({ C1: MANAGED, C2: LEGACY })[channel],
      managedRoomFor: (channel) => (channel === 'C1' ? MANAGED : undefined),
    },
    rooms: {
      setSubject: async (room, subject) => {
        calls.push(`subject ${room} ${subject}`);
        subjects.set(room, subject);
      },
      subjectOf: async (room) => subjects.get(room),
    },
    slack: {
      topicOf: async (channel) => {
        calls.push(`info ${channel}`);
        return slackTopic;
      },
      setTopic: async (channel, topic) => {
        calls.push(`topic ${channel} ${topic}`);
      },
    },
    toXmpp: async (text) => text.replaceAll('&amp;', '&'),
    logger: silent,
  });
  return { calls, topics };
};

describe('Topics from Slack', () => {
  it('sets the room subject from the channel topic', async () => {
    const { calls, topics } = setUp();
    await topics.fromSlack('C1', { topic: 'Lunch &amp; learn' });
    assert.deepEqual(calls, [`subject ${MANAGED} Lunch & learn`]);
  });

  it('falls back to the channel purpose when there is no topic', async () => {
    const { calls, topics } = setUp();
    await topics.fromSlack('C1', { topic: ' ', purpose: 'Talk about lunch' });
    assert.deepEqual(calls, [`subject ${MANAGED} Talk about lunch`]);
  });

  it('asks Slack for the topic and purpose when it was not told them', async () => {
    const { calls, topics } = setUp({ topic: '', purpose: 'Talk about lunch' });
    await topics.fromSlack('C1');
    assert.deepEqual(calls, ['info C1', `subject ${MANAGED} Talk about lunch`]);
  });

  it('leaves a subject that already matches', async () => {
    const { calls, topics } = setUp({}, 'Lunch');
    await topics.fromSlack('C1', { topic: 'Lunch' });
    await topics.fromSlack('C1', { topic: '', purpose: '' });
    assert.deepEqual(calls, [`subject ${MANAGED} `]);
  });

  it('does not clear a room that has no subject', async () => {
    const { calls, topics } = setUp({}, undefined);
    await topics.fromSlack('C1', { topic: '', purpose: '' });
    assert.deepEqual(calls, []);
  });

  it('never changes the subject of a room it does not manage', async () => {
    const { calls, topics } = setUp();
    await topics.fromSlack('C2', { topic: 'Lunch' });
    await topics.fromSlack('C9', { topic: 'Lunch' });
    assert.deepEqual(calls, []);
  });
});

describe('Topics at startup', () => {
  it('sets the room subject from the channel topic when they differ', async () => {
    const { calls, topics } = setUp({}, 'Old');
    await topics.reconcile('C1', { topic: 'New' });
    assert.deepEqual(calls, [`subject ${MANAGED} New`]);
  });

  it('keeps a room subject when the channel has no topic or purpose, and copies it to Slack', async () => {
    const { calls, topics } = setUp({ topic: '', purpose: '' }, 'Lunch');
    await topics.reconcile('C1');
    await topics.reconcile('C2', { topic: '' });
    assert.deepEqual(calls, ['info C1', 'topic C1 Lunch', 'topic C2 Lunch']);
  });

  it('only reads the subject of a room it does not manage', async () => {
    const { calls, topics } = setUp({}, 'Old');
    await topics.reconcile('C2', { topic: 'New' });
    assert.deepEqual(calls, []);
  });

  it('does nothing when both sides match', async () => {
    const { calls, topics } = setUp({}, 'Lunch');
    await topics.reconcile('C1', { topic: 'Lunch' });
    assert.deepEqual(calls, []);
  });
});

describe('Topics from XMPP', () => {
  it('sets the channel topic from a subject change', async () => {
    const { calls, topics } = setUp();
    await topics.fromXmpp({ room: MANAGED, nick: 'alice', subject: 'Lunch\nat noon' });
    assert.deepEqual(calls, ['topic C1 Lunch at noon']);
  });

  it('copies the subject of a room it does not manage to the channel', async () => {
    const { calls, topics } = setUp();
    await topics.fromXmpp({ room: LEGACY, nick: 'alice', subject: 'Lunch' });
    assert.deepEqual(calls, ['topic C2 Lunch']);
  });

  it('ignores rooms that are not bridged', async () => {
    const { calls, topics } = setUp();
    await topics.fromXmpp({ room: 'other@muc.example.org', nick: 'alice', subject: 'Lunch' });
    assert.deepEqual(calls, []);
  });

  it('cuts a subject down to the longest topic Slack takes', () => {
    assert.equal(Array.from(slackTopicFor('🍕'.repeat(300))).length, SLACK_TOPIC_LIMIT);
  });
});
