export type DirectConversation = { channel: string; partner: string };

export const conversationKey = (channel: string, partner: string): string => `${channel} ${partner.toLowerCase()}`;

export const readConversation = (key: string): DirectConversation | undefined => {
  const [channel, partner, ...rest] = key.split(' ');
  return channel && partner && rest.length === 0 ? { channel, partner } : undefined;
};
