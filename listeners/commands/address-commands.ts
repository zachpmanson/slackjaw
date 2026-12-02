import type { AllMiddlewareArgs, SlackCommandMiddlewareArgs } from '@slack/bolt';
import { type AddressCommand, addressLocalpart } from '../../bridge/address-commands.js';
import { type DirectMessages, slackHelpReply } from '../../bridge/direct-messages.js';
import { puppetNick, type SlackSender } from '../../bridge/puppets.js';
import { escapeForSlack } from '../../bridge/relay.js';
import type { DateSettings } from '../../bridge/slack-dates.js';
import { directMessageText } from '../direct-messages/index.js';
import { findSender, type RelayContext, relaySlackMessage, settled } from '../messages/relay-to-xmpp.js';

type CommandArgs = AllMiddlewareArgs & SlackCommandMiddlewareArgs;

export type AddressCommandContext = {
  relay: RelayContext;
  directMessages: Pick<DirectMessages, 'fromSlack' | 'isAllowed'>;
  openDm: (userId: string) => Promise<string>;
  allowedDomains: ReadonlySet<string>;
  dates?: DateSettings;
};

const roomNickOf = (relay: RelayContext, room: string, address: string): string | undefined => {
  for (const [nick, jid] of relay.mentions.peopleByNickIn?.(room) ?? []) {
    if (jid.split('/')[0].toLowerCase() === address) {
      return nick;
    }
  }
  return undefined;
};

const addressing = (relay: RelayContext, room: string, nick: string, address: string): RelayContext => {
  const peopleByNickIn = (wanted: string): ReadonlyMap<string, string> => {
    const people = new Map(relay.mentions.peopleByNickIn?.(wanted) ?? []);
    if (wanted === room && !people.has(nick)) {
      people.set(nick, address);
    }
    return people;
  };
  return { ...relay, mentions: { ...relay.mentions, peopleByNickIn } };
};

const helpText = (
  { command, address }: AddressCommand,
  room: string | undefined,
  nickInRoom: string | undefined,
  botUserId: string,
): string => {
  const usage = `\`${command} <message>\` sends a message to ${address}.`;
  if (!room) {
    return `${usage} This channel isn't bridged to XMPP, so it goes as a direct message from you, and the reply appears in your direct messages with <@${botUserId}>.`;
  }
  const presence = nickInRoom
    ? `${address} is in that room as ${nickInRoom}.`
    : `${address} isn't in that room right now.`;
  return `${usage} Here it goes to the room ${room}, addressed to them. ${presence}`;
};

const asSlackUser = (sender: SlackSender) => ({
  username: puppetNick(sender),
  ...(sender.avatarUrl ? { icon_url: sender.avatarUrl } : {}),
});

const sayInRoom = async (
  target: AddressCommand,
  context: AddressCommandContext,
  room: string,
  { command, client, logger }: CommandArgs,
) => {
  const nick = roomNickOf(context.relay, room, target.address) ?? addressLocalpart(target.address);
  const sender = await findSender(client, command.user_id);
  const text = `${escapeForSlack(nick)}: ${command.text.trim()}`;
  const posted = await client.chat.postMessage({ channel: command.channel_id, text, ...asSlackUser(sender) });
  await relaySlackMessage(
    addressing(context.relay, room, nick, target.address),
    client,
    logger,
  )({
    channel: command.channel_id,
    user: command.user_id,
    text,
    ...(posted.ts ? { ts: posted.ts } : {}),
  });
};

const sayDirectly = async (
  target: AddressCommand,
  context: AddressCommandContext,
  { command, client, respond }: CommandArgs,
) => {
  if (!context.directMessages.isAllowed(target.address)) {
    await respond({
      response_type: 'ephemeral',
      text: slackHelpReply({ kind: 'not-allowed', address: target.address }, context.allowedDomains),
    });
    return;
  }
  const text = command.text.trim();
  const sender = await findSender(client, command.user_id);
  const { body, mentions } = await directMessageText(
    client,
    text,
    context.relay.componentDomain,
    context.dates,
    context.relay.mentions.format,
  );
  const dm = await context.openDm(command.user_id);
  const posted = await client.chat.postMessage({
    channel: dm,
    text: `${target.address}: ${text}`,
    ...asSlackUser(sender),
  });
  await context.directMessages.fromSlack(sender, target.address, body, mentions, [], {
    channel: dm,
    ...(posted.ts ? { ts: posted.ts } : {}),
  });
  if (command.channel_id !== dm) {
    await respond({
      response_type: 'ephemeral',
      text: `This channel isn't bridged to XMPP, so I sent that to ${target.address} as a direct message. The reply will appear in your direct messages with <@${context.relay.own.userId}>.`,
    });
  }
};

export const answerAddressCommand =
  (target: AddressCommand, context: AddressCommandContext) => async (args: CommandArgs) => {
    const { command, ack, respond, logger } = args;
    await ack();
    const room = context.relay.bridges.roomFor(command.channel_id);
    try {
      if (!command.text.trim()) {
        const nickInRoom = room ? roomNickOf(context.relay, room, target.address) : undefined;
        await respond({
          response_type: 'ephemeral',
          text: helpText(target, room, nickInRoom, context.relay.own.userId),
        });
        return;
      }
      if (room) {
        await sayInRoom(target, context, room, args);
      } else {
        await sayDirectly(target, context, args);
      }
    } catch (error) {
      logger.error(`Unable to send ${target.command} to ${target.address}`, error);
      await settled(respond({ response_type: 'ephemeral', text: `I couldn't send that to ${target.address}.` }));
    }
  };
