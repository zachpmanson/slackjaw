import assert from 'node:assert';
import { describe, it } from 'node:test';
import { xml } from '@xmpp/component';
import { archiveQuery, delay, MAM, readArchivedStanza, readArchiveFin } from '../../bridge/mam-stanzas.js';

const ROOM = 'general@muc.example.org';
const RSM = 'http://jabber.org/protocol/rsm';

const result = (attrs: Record<string, string>, stamp?: string, jid?: string) =>
  xml(
    'message',
    { from: ROOM, to: 'slack.example.org/slackjaw' },
    xml(
      'result',
      { xmlns: MAM, ...attrs },
      xml(
        'forwarded',
        { xmlns: 'urn:xmpp:forward:0' },
        xml(
          'message',
          { from: `${ROOM}/ann`, type: 'groupchat' },
          ...(jid ? [xml('x', { xmlns: 'http://jabber.org/protocol/muc#user' }, xml('item', { jid }))] : []),
          xml('body', {}, 'hi'),
        ),
        ...(stamp ? [xml('delay', { xmlns: 'urn:xmpp:delay', stamp })] : []),
      ),
    ),
  );

describe('archiveQuery', () => {
  it('asks for the last page of the room archive since a time', () => {
    const query = archiveQuery('slack.example.org/slackjaw', ROOM, 'q1', {
      start: new Date('2026-12-01T00:00:00Z'),
      before: '',
      max: 100,
    });
    assert.equal(query.attrs.to, ROOM);
    assert.equal(query.attrs.type, 'set');
    const body = query.getChild('query', MAM);
    assert.equal(body?.attrs.queryid, 'q1');
    const fields = body?.getChild('x', 'jabber:x:data')?.getChildren('field') ?? [];
    assert.deepEqual(
      fields.map((field) => [field.attrs.var, field.getChildText('value')]),
      [
        ['FORM_TYPE', MAM],
        ['start', '2026-12-01T00:00:00.000Z'],
      ],
    );
    assert.equal(body?.getChild('set', RSM)?.getChildText('max'), '100');
    assert.equal(body?.getChild('set', RSM)?.getChildText('before'), '');
  });

  it('pages back from a message ID', () => {
    const query = archiveQuery('b', ROOM, 'q1', { start: new Date(0), before: 's5', max: 10 });
    assert.equal(query.getChild('query', MAM)?.getChild('set', RSM)?.getChildText('before'), 's5');
  });
});

describe('readArchivedStanza', () => {
  it('reads the archive ID, the time and the original message', () => {
    const archived = readArchivedStanza(result({ queryid: 'q1', id: 's1' }, '2026-12-01T10:00:00.5Z'));
    assert.equal(archived?.queryId, 'q1');
    assert.equal(archived?.stanzaId, 's1');
    assert.deepEqual(archived?.sentAt, new Date('2026-12-01T10:00:00.500Z'));
    assert.equal(archived?.message.getChildText('body'), 'hi');
    assert.equal(archived?.realJid, undefined);
  });

  it('reads the sender address when the room shows it', () => {
    const archived = readArchivedStanza(result({ queryid: 'q1', id: 's1' }, '2026-12-01T10:00:00Z', 'ann@x.org/a'));
    assert.equal(archived?.realJid, 'ann@x.org/a');
  });

  it('ignores results without a time, an ID or a query ID, and other messages', () => {
    assert.equal(readArchivedStanza(result({ queryid: 'q1', id: 's1' })), null);
    assert.equal(readArchivedStanza(result({ queryid: 'q1' }, '2026-12-01T10:00:00Z')), null);
    assert.equal(readArchivedStanza(result({ id: 's1' }, '2026-12-01T10:00:00Z')), null);
    assert.equal(readArchivedStanza(result({ queryid: 'q1', id: 's1' }, 'yesterday')), null);
    assert.equal(readArchivedStanza(xml('message', { type: 'groupchat' }, xml('body', {}, 'hi'))), null);
  });
});

describe('readArchiveFin', () => {
  it('reads whether the archive has no older messages and the first ID of the page', () => {
    const fin = xml(
      'iq',
      { type: 'result' },
      xml('fin', { xmlns: MAM, complete: 'true' }, xml('set', { xmlns: RSM }, xml('first', {}, 's1'))),
    );
    assert.deepEqual(readArchiveFin(fin), { complete: true, first: 's1' });
    assert.deepEqual(readArchiveFin(xml('iq', { type: 'result' }, xml('fin', { xmlns: MAM }))), { complete: false });
  });
});

describe('delay', () => {
  it('marks a message with when it was first sent and who delayed it', () => {
    const marker = delay(new Date('2026-12-01T10:00:00Z'), 'slack.example.org');
    assert.deepEqual(marker.attrs, {
      xmlns: 'urn:xmpp:delay',
      stamp: '2026-12-01T10:00:00.000Z',
      from: 'slack.example.org',
    });
  });
});
