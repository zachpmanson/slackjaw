export const XMPP_FORMATS = ['styling', 'markdown'] as const;

export type XmppFormat = (typeof XMPP_FORMATS)[number];

const isXmppFormat = (value: string): value is XmppFormat => (XMPP_FORMATS as readonly string[]).includes(value);

export const readXmppFormat = (value: string | undefined): XmppFormat => {
  const format = value?.trim().toLowerCase() || 'styling';
  if (!isXmppFormat(format)) {
    throw new Error(`SLACKJAW_XMPP_FORMAT must be one of ${XMPP_FORMATS.join(', ')}, not ${value}`);
  }
  return format;
};
