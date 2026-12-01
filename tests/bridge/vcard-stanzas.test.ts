import assert from 'node:assert';
import { describe, it } from 'node:test';
import { joinPresence } from '../../bridge/muc-stanzas.js';
import { avatarUpdate, VCARD, VCARD_UPDATE, vcard } from '../../bridge/vcard-stanzas.js';

describe('vcard', () => {
  it('carries the nick and the photo as base64', () => {
    const card = vcard({ nick: 'Zach', photo: { type: 'image/png', data: Buffer.from('png bytes') } });
    assert.equal(card.attrs.xmlns, VCARD);
    assert.equal(card.getChildText('FN'), 'Zach');
    assert.equal(card.getChildText('NICKNAME'), 'Zach');
    assert.equal(card.getChild('PHOTO')?.getChildText('TYPE'), 'image/png');
    assert.equal(card.getChild('PHOTO')?.getChildText('BINVAL'), Buffer.from('png bytes').toString('base64'));
  });

  it('leaves out the photo when there is none', () => {
    const card = vcard({ nick: 'Zach' });
    assert.equal(card.getChildText('NICKNAME'), 'Zach');
    assert.equal(card.getChild('PHOTO'), undefined);
  });

  it('is empty for unknown addresses', () => {
    assert.equal(vcard().toString(), `<vCard xmlns="${VCARD}"/>`);
  });
});

describe('avatar in join presence', () => {
  it('advertises the photo hash', () => {
    assert.equal(avatarUpdate('abc123').toString(), `<x xmlns="${VCARD_UPDATE}"><photo>abc123</photo></x>`);
    const presence = joinPresence('zach@user.example.org/slackjaw', 'general@muc.example.org', 'Zach', 'abc123');
    assert.equal(presence.getChild('x', VCARD_UPDATE)?.getChildText('photo'), 'abc123');
  });

  it('says nothing about the avatar before the hash is known', () => {
    const presence = joinPresence('zach@user.example.org/slackjaw', 'general@muc.example.org', 'Zach');
    assert.equal(presence.getChild('x', VCARD_UPDATE), undefined);
  });
});
