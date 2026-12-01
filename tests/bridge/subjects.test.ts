import assert from 'node:assert';
import { describe, it } from 'node:test';
import { xml } from '@xmpp/component';
import { RoomSubjects, readRoomSubject, subjectMessage } from '../../bridge/subjects.js';

const ROOM = 'general@muc.example.org';
const noBridgeNicks = () => false;

const subjectFrom = (from: string, subject: string, body?: string) =>
  xml(
    'message',
    { from, to: 'user.example.org/slackjaw', type: 'groupchat' },
    xml('subject', {}, subject),
    ...(body ? [xml('body', {}, body)] : []),
  );

describe('readRoomSubject', () => {
  it('reads a subject change and who made it', () => {
    assert.deepEqual(readRoomSubject(subjectFrom(`${ROOM}/alice`, 'Lunch at noon')), {
      room: ROOM,
      nick: 'alice',
      subject: 'Lunch at noon',
    });
  });

  it('reads a subject the room itself sent, and an empty subject', () => {
    assert.deepEqual(readRoomSubject(subjectFrom(ROOM, '')), { room: ROOM, subject: '' });
  });

  it('ignores a message that has a body as well as a subject', () => {
    assert.equal(readRoomSubject(subjectFrom(`${ROOM}/alice`, 'Lunch', 'hello')), null);
  });

  it('ignores messages without a subject', () => {
    assert.equal(
      readRoomSubject(xml('message', { from: `${ROOM}/alice`, type: 'groupchat' }, xml('body', {}, 'hi'))),
      null,
    );
  });
});

describe('subjectMessage', () => {
  it('sets a subject with a groupchat message and no body', () => {
    assert.equal(
      subjectMessage('user.example.org/slackjaw', ROOM, 'Lunch').toString(),
      `<message from="user.example.org/slackjaw" to="${ROOM}" type="groupchat"><subject>Lunch</subject></message>`,
    );
  });
});

describe('RoomSubjects', () => {
  it('does not treat the subject that arrives on join as a change', () => {
    const subjects = new RoomSubjects(10);
    subjects.joining(ROOM);
    assert.equal(subjects.receive({ room: ROOM, nick: 'alice', subject: 'Old' }, noBridgeNicks), false);
    assert.equal(subjects.receive({ room: ROOM, nick: 'alice', subject: 'New' }, noBridgeNicks), true);
  });

  it('treats the join subject as not a change again after rejoining', () => {
    const subjects = new RoomSubjects(10);
    subjects.joining(ROOM);
    subjects.receive({ room: ROOM, subject: '' }, noBridgeNicks);
    subjects.joining(ROOM);
    assert.equal(subjects.receive({ room: ROOM, nick: 'alice', subject: 'Old' }, noBridgeNicks), false);
  });

  it('does not treat a subject set by the bridge or its puppets as a change', () => {
    const subjects = new RoomSubjects(10);
    subjects.joining(ROOM);
    subjects.receive({ room: ROOM, subject: '' }, noBridgeNicks);
    assert.equal(
      subjects.receive({ room: ROOM, nick: 'slack', subject: 'From Slack' }, (nick) => nick === 'slack'),
      false,
    );
    assert.equal(subjects.receive({ room: ROOM, subject: 'From the room' }, noBridgeNicks), false);
  });

  it('waits for the join subject before saying what the subject is', async () => {
    const subjects = new RoomSubjects(1_000);
    subjects.joining(ROOM);
    const current = subjects.current(ROOM);
    subjects.receive({ room: ROOM, nick: 'alice', subject: 'Lunch' }, noBridgeNicks);
    assert.equal(await current, 'Lunch');
  });

  it('gives up waiting for a room that sends no subject', async () => {
    const subjects = new RoomSubjects(5);
    subjects.joining(ROOM);
    assert.equal(await subjects.current(ROOM), undefined);
  });

  it('forgets the subject of a room it left', async () => {
    const subjects = new RoomSubjects(5);
    subjects.joining(ROOM);
    subjects.receive({ room: ROOM, subject: 'Lunch' }, noBridgeNicks);
    subjects.forget(ROOM);
    assert.equal(await subjects.current(ROOM), undefined);
  });
});
