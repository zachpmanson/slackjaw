import { xml } from '@xmpp/component';
import type { Element } from '@xmpp/xml';

export const VCARD = 'vcard-temp';
export const VCARD_UPDATE = 'vcard-temp:x:update';

export type VcardPhoto = {
  type: string;
  data: Buffer;
};

export type VcardProfile = {
  nick: string;
  photo?: VcardPhoto;
};

export const vcard = (profile?: VcardProfile): Element => {
  if (!profile) {
    return xml('vCard', { xmlns: VCARD });
  }
  const { nick, photo } = profile;
  return xml(
    'vCard',
    { xmlns: VCARD },
    xml('FN', {}, nick),
    xml('NICKNAME', {}, nick),
    ...(photo ? [xml('PHOTO', {}, xml('TYPE', {}, photo.type), xml('BINVAL', {}, photo.data.toString('base64')))] : []),
  );
};

export const avatarUpdate = (photoHash: string): Element =>
  xml('x', { xmlns: VCARD_UPDATE }, xml('photo', {}, photoHash));
