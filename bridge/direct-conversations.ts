import type { MessageIds, RelayedMessage } from './message-ids.js';

export type DirectConversation = { channel: string; partner: string };

export const conversationKey = (channel: string, partner: string): string => `${channel} ${partner.toLowerCase()}`;

export const readConversation = (key: string): DirectConversation | undefined => {
  const [channel, partner, ...rest] = key.split(' ');
  return channel && partner && rest.length === 0 ? { channel, partner } : undefined;
};

export const eitherXmppId = (
  messageIds: Pick<MessageIds, 'byStanzaId' | 'byOriginId'>,
): Pick<MessageIds, 'byStanzaId' | 'byOriginId'> => {
  const find = (conversation: string, id: string): RelayedMessage | undefined =>
    messageIds.byStanzaId(conversation, id) ?? messageIds.byOriginId(conversation, id);
  return { byStanzaId: find, byOriginId: find };
};
