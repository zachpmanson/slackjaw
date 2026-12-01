import assert from 'node:assert';
import { describe, it } from 'node:test';
import { xml } from '@xmpp/component';
import {
  affiliationListRequest,
  changedConfigFields,
  configFormSubmit,
  mediatedInvite,
  missingConfigFields,
  readAffiliationList,
  readJoinPresence,
} from '../../bridge/muc-stanzas.js';
import { roomCandidates } from '../../bridge/room-names.js';

const ROOM = 'general@muc.example.org';
const MUC_USER = 'http://jabber.org/protocol/muc#user';

const selfPresence = (...codes: string[]) =>
  xml(
    'presence',
    { from: `${ROOM}/slack_` },
    xml('x', { xmlns: MUC_USER }, ...codes.map((code) => xml('status', { code }))),
  );

const STANZA_ERRORS = 'urn:ietf:params:xml:ns:xmpp-stanzas';

const errorPresence = (condition: string) =>
  xml(
    'presence',
    { from: `${ROOM}/slack`, type: 'error' },
    xml(
      'error',
      { type: 'cancel' },
      xml('text', { xmlns: STANZA_ERRORS }, 'Explanation from the server'),
      xml(condition, { xmlns: STANZA_ERRORS }),
    ),
  );

describe('readJoinPresence', () => {
  it('reads the nick the room gave the bridge', () => {
    assert.deepEqual(readJoinPresence(selfPresence('110')), { kind: 'joined', nick: 'slack_' });
  });

  it('knows when the join created the room', () => {
    assert.deepEqual(readJoinPresence(selfPresence('110', '201')), { kind: 'created', nick: 'slack_' });
  });

  it('ignores presence of other occupants', () => {
    assert.equal(readJoinPresence(selfPresence()), null);
  });

  it('separates a taken nick from a refusal', () => {
    assert.deepEqual(readJoinPresence(errorPresence('conflict')), { kind: 'conflict' });
    assert.deepEqual(readJoinPresence(errorPresence('registration-required')), {
      kind: 'refused',
      condition: 'registration-required',
    });
  });
});

describe('configFormSubmit', () => {
  const form = xml(
    'x',
    { xmlns: 'jabber:x:data', type: 'form' },
    xml('field', { var: 'FORM_TYPE', type: 'hidden' }, xml('value', {}, 'http://jabber.org/protocol/muc#roomconfig')),
    xml('field', { type: 'fixed' }, xml('value', {}, 'Room settings')),
    xml('field', { var: 'muc#roomconfig_roomname' }, xml('value', {}, '')),
    xml('field', { var: 'muc#roomconfig_maxusers' }, xml('value', {}, '200')),
  );

  it('keeps current values and overrides the requested ones', () => {
    const query = configFormSubmit('bridge.example.org/slackjaw', ROOM, form, {
      'muc#roomconfig_roomname': '#general',
    }).getChild('query');
    const fields = query?.getChild('x')?.getChildren('field') ?? [];
    assert.deepEqual(
      fields.map((field) => [field.attrs.var, field.getChildText('value')]),
      [
        ['FORM_TYPE', 'http://jabber.org/protocol/muc#roomconfig'],
        ['muc#roomconfig_roomname', '#general'],
        ['muc#roomconfig_maxusers', '200'],
      ],
    );
  });

  it('finds the fields whose value would change, reading booleans either way', () => {
    const current = xml(
      'x',
      { xmlns: 'jabber:x:data', type: 'form' },
      xml('field', { var: 'muc#roomconfig_publicroom', type: 'boolean' }, xml('value', {}, 'false')),
      xml('field', { var: 'muc#roomconfig_membersonly', type: 'boolean' }, xml('value', {}, '1')),
      xml('field', { var: 'muc#roomconfig_roomname' }, xml('value', {}, '#general')),
    );
    assert.deepEqual(
      changedConfigFields(current, {
        'muc#roomconfig_publicroom': '0',
        'muc#roomconfig_membersonly': '1',
        'muc#roomconfig_roomname': '#general',
        mam: '1',
      }),
      [],
    );
    assert.deepEqual(
      changedConfigFields(current, { 'muc#roomconfig_publicroom': '1', 'muc#roomconfig_membersonly': 'false' }),
      ['muc#roomconfig_publicroom', 'muc#roomconfig_membersonly'],
    );
  });

  it('reports requested fields the server does not offer', () => {
    assert.deepEqual(missingConfigFields(form, { 'muc#roomconfig_roomname': '#g', mam: '1' }), ['mam']);
  });
});

describe('roomCandidates', () => {
  it('tries the channel name, then the name with the channel ID', () => {
    assert.deepEqual(roomCandidates('C0ABC', 'general', 'muc.example.org'), [
      'general@muc.example.org',
      'general-c0abc@muc.example.org',
    ]);
  });

  it('uses the channel ID for names that are not valid room addresses', () => {
    assert.deepEqual(roomCandidates('C0ABC', 'お知らせ', 'muc.example.org'), ['c0abc@muc.example.org']);
  });
});

describe('room affiliations', () => {
  it('asks a room for one affiliation list', () => {
    assert.equal(
      affiliationListRequest('bridge.example.org/slackjaw', ROOM, 'member').toString(),
      `<iq from="bridge.example.org/slackjaw" type="get" to="${ROOM}"><query xmlns="http://jabber.org/protocol/muc#admin"><item affiliation="member"/></query></iq>`,
    );
  });

  it('reads the bare addresses on an affiliation list', () => {
    const response = xml(
      'iq',
      { type: 'result' },
      xml(
        'query',
        { xmlns: 'http://jabber.org/protocol/muc#admin' },
        xml('item', { affiliation: 'member', jid: 'PingBot@chat.example.org/phone' }),
        xml('item', { affiliation: 'member', jid: 'other@chat.example.org' }),
        xml('item', { affiliation: 'member' }),
      ),
    );
    assert.deepEqual(readAffiliationList(response), ['pingbot@chat.example.org', 'other@chat.example.org']);
  });

  it('invites through the room with a reason (XEP-0045 mediated invite)', () => {
    assert.equal(
      mediatedInvite('bridge.example.org/slackjaw', ROOM, 'pingbot@chat.example.org', 'Slack #general').toString(),
      `<message from="bridge.example.org/slackjaw" to="${ROOM}"><x xmlns="${MUC_USER}"><invite to="pingbot@chat.example.org"><reason>Slack #general</reason></invite></x></message>`,
    );
  });
});
