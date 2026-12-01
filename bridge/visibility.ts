export const visibilityConfiguration = (isPrivate: boolean): Record<string, string> => ({
  'muc#roomconfig_publicroom': isPrivate ? '0' : '1',
  'muc#roomconfig_membersonly': isPrivate ? '1' : '0',
  mam: '1',
});

export const describeVisibility = (isPrivate: boolean): string =>
  isPrivate ? 'hidden and members-only' : 'listed and open';

const CONVERSIONS: Record<string, boolean> = {
  channel_convert_to_private: true,
  channel_convert_to_public: false,
};

export const visibilityAfterConversion = (subtype: string | undefined): boolean | undefined =>
  subtype === undefined ? undefined : CONVERSIONS[subtype];
