import type { BridgeLogger, Bridges } from './bridges.js';
import type { RoomRetraction } from './edits.js';
import type { MessageIds, RelayedMessage } from './message-ids.js';

export type RetractionsToSlack = {
  bridges: Pick<Bridges, 'channelFor'>;
  messageIds: Pick<MessageIds, 'byStanzaId' | 'byOriginId'>;
  senderOf: (room: string, nick: string, occupantId?: string) => string;
  deleteMessage: (channel: string, ts: string) => Promise<unknown>;
  deleteFile?: (fileId: string) => Promise<unknown>;
  logger: BridgeLogger;
};

const UNDELETABLE = new Set(['cant_delete_message', 'message_not_found']);

const slackError = (error: unknown): string | undefined =>
  (error as { data?: { error?: string } } | undefined)?.data?.error;

const cameFromSlack = (relayed: RelayedMessage) => !relayed.sender && !!relayed.originId;

export const relayRetractionsToSlack =
  ({ bridges, messageIds, senderOf, deleteMessage, deleteFile, logger }: RetractionsToSlack) =>
  async (retraction: RoomRetraction): Promise<void> => {
    const { room, nick, id, moderated } = retraction;
    const channel = bridges.channelFor(room);
    if (!channel) {
      return;
    }
    const relayed = moderated
      ? messageIds.byStanzaId(room, id)
      : (messageIds.byStanzaId(room, id) ?? messageIds.byOriginId(room, id));
    if (!relayed || relayed.channel !== channel) {
      return;
    }
    if (moderated && cameFromSlack(relayed)) {
      logger.info(`Keeping Slack message ${channel} ${relayed.ts}: Slack only lets the bridge delete its own posts`);
      return;
    }
    if (!moderated && relayed.sender !== senderOf(room, nick, retraction.occupantId)) {
      logger.info(`Skipping a retraction by ${nick} in ${room}: it retracts no message they sent here`);
      return;
    }
    for (const ts of [relayed.ts, ...(relayed.laterPartsTs ?? [])]) {
      try {
        await deleteMessage(channel, ts);
      } catch (error) {
        if (!UNDELETABLE.has(slackError(error) ?? '')) {
          throw error;
        }
        logger.info(`Unable to delete Slack message ${channel} ${ts}: ${slackError(error)}`);
      }
    }
    if (relayed.fileId && deleteFile) {
      try {
        await deleteFile(relayed.fileId);
      } catch (error) {
        logger.info(`Unable to delete Slack file ${relayed.fileId}: ${slackError(error) ?? error}`);
      }
    }
  };
