import assert from 'node:assert';
import { describe, it } from 'node:test';
import { xml } from '@xmpp/component';
import { type AvatarLinks, avatarUrl, RoomOccupants, readOccupantPresence } from '../../bridge/occupants.js';

const ROOM = 'general@muc.slack.example.org';
const MUC_USER = 'http://jabber.org/protocol/muc#user';
const HASH = 'b2bbe763c7e1828c750d53f78550709a6fea19be';
const OTHER_HASH = '0123456789abcdef0123456789abcdef01234567';
const LINKS: AvatarLinks = {
  urlBase: 'https://chat.example.org/avatar',
  domains: new Set(['chat.example.org']),
};

type PresenceOptions = {
  type?: string;
  jid?: string;
  newNick?: string;
  codes?: string[];
  photo?: string;
};

const presence = (nick: string, { type, jid, newNick, codes = [], photo }: PresenceOptions = {}) =>
  xml(
    'presence',
    { from: `${ROOM}/${nick}`, to: 'user.slack.example.org/slackjaw', ...(type ? { type } : {}) },
    ...(photo === undefined ? [] : [xml('x', { xmlns: 'vcard-temp:x:update' }, xml('photo', {}, photo))]),
    xml(
      'x',
      { xmlns: MUC_USER },
      xml('item', {
        affiliation: 'member',
        role: 'participant',
        ...(jid ? { jid } : {}),
        ...(newNick ? { nick: newNick } : {}),
      }),
      ...codes.map((code) => xml('status', { code })),
    ),
  );

const tracked = (...stanzas: ReturnType<typeof xml>[]) => {
  const occupants = new RoomOccupants();
  for (const stanza of stanzas) {
    const read = readOccupantPresence(stanza);
    if (read) {
      occupants.apply(read);
    }
  }
  return occupants;
};

describe('readOccupantPresence', () => {
  it('reads the real bare JID and photo hash of an occupant', () => {
    assert.deepEqual(readOccupantPresence(presence('Zach', { jid: 'Zach@Chat.example.org/phone', photo: HASH })), {
      kind: 'available',
      room: ROOM,
      nick: 'Zach',
      jid: 'zach@chat.example.org',
      photoHash: HASH,
    });
  });

  it('reads an occupant of a room that hides real JIDs', () => {
    assert.deepEqual(readOccupantPresence(presence('Zach')), { kind: 'available', room: ROOM, nick: 'Zach' });
  });

  it('reads an empty photo as no avatar', () => {
    assert.equal(
      (readOccupantPresence(presence('Zach', { jid: 'zach@chat.example.org', photo: '' })) as { photoHash?: string })
        .photoHash,
      '',
    );
  });

  it('reads a leaving occupant', () => {
    assert.deepEqual(readOccupantPresence(presence('Zach', { type: 'unavailable' })), {
      kind: 'left',
      room: ROOM,
      nick: 'Zach',
    });
  });

  it('reads a nick change', () => {
    assert.deepEqual(readOccupantPresence(presence('Zach', { type: 'unavailable', newNick: 'zpm', codes: ['303'] })), {
      kind: 'renamed',
      room: ROOM,
      nick: 'Zach',
      newNick: 'zpm',
    });
  });

  it('ignores errors, other presence types and presence from the room itself', () => {
    assert.equal(readOccupantPresence(presence('Zach', { type: 'error' })), null);
    assert.equal(readOccupantPresence(presence('Zach', { type: 'subscribe' })), null);
    assert.equal(readOccupantPresence(xml('presence', { from: ROOM })), null);
    assert.equal(readOccupantPresence(xml('message', { from: `${ROOM}/Zach` })), null);
  });
});

describe('RoomOccupants', () => {
  it('remembers who is behind each nick', () => {
    const occupants = tracked(presence('Zach', { jid: 'zach@chat.example.org/phone', photo: HASH }));
    assert.deepEqual(occupants.at(ROOM, 'Zach'), { jid: 'zach@chat.example.org', photoHash: HASH });
    assert.equal(occupants.at(ROOM, 'zach'), undefined);
    assert.equal(occupants.at('other@muc.slack.example.org', 'Zach'), undefined);
  });

  it('keeps the photo hash when a presence update does not mention it', () => {
    const occupants = tracked(
      presence('Zach', { jid: 'zach@chat.example.org', photo: HASH }),
      presence('Zach', { jid: 'zach@chat.example.org' }),
    );
    assert.equal(occupants.at(ROOM, 'Zach')?.photoHash, HASH);
  });

  it('follows a changed avatar', () => {
    const occupants = tracked(
      presence('Zach', { jid: 'zach@chat.example.org', photo: HASH }),
      presence('Zach', { jid: 'zach@chat.example.org', photo: OTHER_HASH }),
    );
    assert.equal(occupants.at(ROOM, 'Zach')?.photoHash, OTHER_HASH);
  });

  it('forgets an occupant who leaves', () => {
    const occupants = tracked(
      presence('Zach', { jid: 'zach@chat.example.org', photo: HASH }),
      presence('Zach', { type: 'unavailable' }),
    );
    assert.equal(occupants.at(ROOM, 'Zach'), undefined);
  });

  it('moves an occupant to their new nick', () => {
    const occupants = tracked(
      presence('Zach', { jid: 'zach@chat.example.org', photo: HASH }),
      presence('Zach', { type: 'unavailable', jid: 'zach@chat.example.org', newNick: 'zpm', codes: ['303'] }),
    );
    assert.equal(occupants.at(ROOM, 'Zach'), undefined);
    assert.deepEqual(occupants.at(ROOM, 'zpm'), { jid: 'zach@chat.example.org', photoHash: HASH });
  });

  it('lists the address of each person in a room, by real JID or else by room nick', () => {
    const occupants = tracked(
      presence('Zach', { jid: 'zach@chat.example.org/phone' }),
      presence('Zach on laptop', { jid: 'zach@chat.example.org/laptop' }),
      presence('guest'),
      presence('slack'),
    );
    assert.deepEqual(occupants.addressesIn(ROOM.toUpperCase(), new Set(['slack'])), [
      'zach@chat.example.org',
      `${ROOM}/guest`,
    ]);
    assert.deepEqual(occupants.addressesIn('other@muc.slack.example.org', new Set()), []);
  });

  it("maps each person's nick in a room to their address, leaving out the bridge's own nicks", () => {
    const occupants = tracked(
      presence('Slippy', { jid: 'slippy@chat.example.org/bot' }),
      presence('guest'),
      presence('slack'),
      presence('Alice', { jid: 'alice@user.slack.example.org/slackjaw' }),
    );
    assert.deepEqual(
      occupants.addressesByNickIn(ROOM.toUpperCase(), new Set(['slack', 'Alice'])),
      new Map([
        ['Slippy', 'slippy@chat.example.org'],
        ['guest', `${ROOM}/guest`],
      ]),
    );
  });

  it('forgets a room the bridge left', () => {
    const occupants = tracked(presence('Zach', { jid: 'zach@chat.example.org', photo: HASH }));
    occupants.forget(ROOM.toUpperCase());
    assert.equal(occupants.at(ROOM, 'Zach'), undefined);
  });
});

describe('avatarUrl', () => {
  it('links to the avatar of an allowed domain, with the hash to bust caches', () => {
    assert.equal(
      avatarUrl({ jid: 'zach@chat.example.org', photoHash: HASH }, LINKS),
      `https://chat.example.org/avatar/zach%40chat.example.org?h=${HASH}`,
    );
  });

  it('encodes the JID as one path segment', () => {
    assert.equal(
      avatarUrl({ jid: 'a+b#c?d%e@chat.example.org', photoHash: HASH }, LINKS),
      `https://chat.example.org/avatar/a%2Bb%23c%3Fd%25e%40chat.example.org?h=${HASH}`,
    );
  });

  it('shows the app icon when the feature is off', () => {
    assert.equal(avatarUrl({ jid: 'zach@chat.example.org', photoHash: HASH }, undefined), undefined);
  });

  it('shows the app icon for a domain outside the allowlist', () => {
    assert.equal(avatarUrl({ jid: 'zach@example.com', photoHash: HASH }, LINKS), undefined);
    assert.equal(avatarUrl({ jid: 'zach@sub.chat.example.org', photoHash: HASH }, LINKS), undefined);
  });

  it('shows the app icon without a real JID', () => {
    assert.equal(avatarUrl({ photoHash: HASH }, LINKS), undefined);
    assert.equal(avatarUrl({ jid: 'chat.example.org', photoHash: HASH }, LINKS), undefined);
    assert.equal(avatarUrl(undefined, LINKS), undefined);
  });

  it('shows the app icon without a photo hash', () => {
    assert.equal(avatarUrl({ jid: 'zach@chat.example.org' }, LINKS), undefined);
    assert.equal(avatarUrl({ jid: 'zach@chat.example.org', photoHash: '' }, LINKS), undefined);
    assert.equal(avatarUrl({ jid: 'zach@chat.example.org', photoHash: 'not-a-hash&x=1' }, LINKS), undefined);
  });
});
