import type {
  AllMiddlewareArgs,
  App,
  BlockAction,
  ButtonAction,
  SlackActionMiddlewareArgs,
  SlackCommandMiddlewareArgs,
  SlackViewMiddlewareArgs,
  ViewSubmitAction,
} from '@slack/bolt';
import type { BotAccess } from '../../bridge/bot-access.js';
import { BotAccountError, type BotAccounts } from '../../bridge/bot-accounts.js';
import {
  botsUsage,
  mayManageBots,
  parseBotsCommand,
  SLACKJAW_COMMAND,
  type SlackAdminLookup,
} from '../../bridge/bot-commands.js';
import { checkBotJid } from '../../bridge/bot-names.js';
import {
  BLOCKS,
  BOT_ACTIONS,
  BOT_VIEWS,
  botListView,
  channelsView,
  createBotView,
  describeScope,
  noticeView,
  passwordView,
  readChannelChoice,
  readCreateForm,
} from '../../bridge/bot-views.js';
import type { Bridges } from '../../bridge/bridges.js';
import type { BotAdminConfig } from '../../bridge/config.js';
import { settled } from '../messages/relay-to-xmpp.js';

type CommandArgs = AllMiddlewareArgs & SlackCommandMiddlewareArgs;
type SubmitArgs = AllMiddlewareArgs & SlackViewMiddlewareArgs<ViewSubmitAction>;
type ButtonArgs = AllMiddlewareArgs & SlackActionMiddlewareArgs<BlockAction<ButtonAction>>;

export type BotCommandContext = {
  config?: BotAdminConfig;
  access: BotAccess;
  accounts?: BotAccounts;
  bridges: Pick<Bridges, 'roomFor'>;
  lookupUser: SlackAdminLookup;
  listWorkspaceAdmins: () => Promise<string[]>;
  tellUser: (userId: string, text: string) => Promise<void>;
};

export const FEATURE_OFF =
  'Managing XMPP bots is turned off. Set SLACKJAW_BOT_DOMAIN and the XMPP API settings to turn it on.';
export const NOT_ALLOWED =
  'Only Slack workspace admins and owners, and the people slackjaw is set up to trust, can manage XMPP bots.';
const MAX_NAMED_MANAGERS = 10;

export const notAllowedMessage = (managers: readonly string[], requester: string): string => {
  const others = [...new Set(managers)].filter((userId) => userId !== requester);
  if (others.length === 0) return NOT_ALLOWED;
  const named = others.slice(0, MAX_NAMED_MANAGERS).map((userId) => `<@${userId}>`);
  const unnamed = others.length - named.length;
  return `${NOT_ALLOWED} Ask ${named.join(', ')}${unnamed > 0 ? `, or one of ${unnamed} more` : ''}.`;
};

const refusal = async (context: BotCommandContext, requester: string): Promise<string> => {
  const workspaceAdmins = await context.listWorkspaceAdmins().catch(() => []);
  return notAllowedMessage([...(context.config?.admins ?? []), ...workspaceAdmins], requester);
};

const mayManage = (context: BotCommandContext, userId: string): Promise<boolean> =>
  context.config ? mayManageBots(userId, context.config.admins, context.lookupUser) : Promise.resolve(false);

const listView = (context: BotCommandContext) => botListView(context.access.list(), !!context.accounts);

const isBridged = (context: BotCommandContext) => (channelId: string) => !!context.bridges.roomFor(channelId);

const addBot = async (context: BotCommandContext, config: BotAdminConfig, command: CommandArgs['command']) => {
  const parsed = parseBotsCommand(command.text);
  if (parsed.kind !== 'add') return '';
  const jid = checkBotJid(parsed.jid, config.allowedDomains);
  if (!jid.ok) return jid.problem;
  const existing = context.access.get(jid.value);
  if (parsed.here) {
    if (!context.bridges.roomFor(command.channel_id)) {
      return "This channel isn't bridged to XMPP, so there is no room to add the bot to.";
    }
    const outcome = await context.access.addChannel(jid.value, command.channel_id);
    return outcome === 'already'
      ? `${jid.value} can already read this channel through the XMPP bridge.`
      : `${jid.value} can now read this channel through the XMPP bridge.`;
  }
  if (existing?.fromConfig || existing?.scope === 'all') {
    return `${jid.value} already has access to every bridged channel.`;
  }
  await context.access.setScope(jid.value, 'all');
  return `${jid.value} now has access to every bridged channel. It gets an invite to each room.`;
};

const removeBot = async (context: BotCommandContext, config: BotAdminConfig, text: string) => {
  const parsed = parseBotsCommand(text);
  if (parsed.kind !== 'remove') return '';
  const jid = checkBotJid(parsed.jid, config.allowedDomains);
  if (!jid.ok) return jid.problem;
  const bot = context.access.get(jid.value);
  if (!bot) return `${jid.value} isn't on the bot list.`;
  if (bot.fromConfig) return `${jid.value} is set in XMPP_ROOM_MEMBERS. Take it out there and restart slackjaw.`;
  await context.access.remove(jid.value);
  return `${jid.value} no longer has access to the bridged rooms slackjaw let it into.`;
};

export const answerBotsCommand = (context: BotCommandContext) => async (args: CommandArgs) => {
  const { command, ack, respond, client, logger } = args;
  await ack();
  const reply = (text: string) => respond({ response_type: 'ephemeral', text });
  const parsed = parseBotsCommand(command.text);
  try {
    if (parsed.kind === 'help') {
      await reply(`${parsed.problem ? `${parsed.problem}\n` : ''}${botsUsage}`);
      return;
    }
    const config = context.config;
    if (!config) {
      await reply(FEATURE_OFF);
      return;
    }
    if (!(await mayManage(context, command.user_id))) {
      await reply(await refusal(context, command.user_id));
      return;
    }
    switch (parsed.kind) {
      case 'list':
        await client.views.open({ trigger_id: command.trigger_id, view: listView(context) });
        return;
      case 'create':
        await client.views.open({ trigger_id: command.trigger_id, view: createBotView(config.domain) });
        return;
      case 'add':
        await reply(await addBot(context, config, command));
        return;
      case 'remove':
        await reply(await removeBot(context, config, command.text));
        return;
    }
  } catch (error) {
    logger.error(`Unable to answer ${SLACKJAW_COMMAND} ${command.text}`, error);
    await settled(reply("Something went wrong. slackjaw's log has the details."));
  }
};

export const submitCreate = (context: BotCommandContext) => async (args: SubmitArgs) => {
  const { ack, body, view, logger } = args;
  const { config, accounts } = context;
  if (!config || !accounts) {
    await ack({ response_action: 'errors', errors: { [BLOCKS.username]: FEATURE_OFF } });
    return;
  }
  if (!(await mayManage(context, body.user.id))) {
    await ack({ response_action: 'errors', errors: { [BLOCKS.username]: NOT_ALLOWED } });
    return;
  }
  const form = readCreateForm(view.state.values, isBridged(context));
  if ('errors' in form) {
    await ack({ response_action: 'errors', errors: form.errors });
    return;
  }
  const creation = await accounts.create(form.request);
  if (creation.kind === 'refused') {
    await ack({ response_action: 'errors', errors: { [BLOCKS.username]: creation.problem } });
    return;
  }
  const notes = [
    `It can read: ${describeScope(form.request.scope)}. It gets an invite to each room.`,
    ...(form.request.avatar ? ['Its avatar is being set. slackjaw will message you if that fails.'] : []),
  ];
  await ack({ response_action: 'update', view: passwordView('Bot created', creation.jid, creation.password, notes) });
  await accounts
    .finishCreating(creation.jid, form.request, (text) => context.tellUser(body.user.id, text))
    .catch((error) => logger.error(`Unable to finish creating ${creation.jid}`, error));
};

export const submitChannels = (context: BotCommandContext) => async (args: SubmitArgs) => {
  const { ack, body, view, client, logger } = args;
  const jid = view.private_metadata;
  const bot = context.access.get(jid);
  if (!(await mayManage(context, body.user.id))) {
    await ack({ response_action: 'errors', errors: { [BLOCKS.channelsMode]: NOT_ALLOWED } });
    return;
  }
  if (!bot || bot.fromConfig) {
    await ack({ response_action: 'errors', errors: { [BLOCKS.channelsMode]: `${jid} can't be changed here.` } });
    return;
  }
  const choice = readChannelChoice(view.state.values, isBridged(context));
  if ('errors' in choice) {
    await ack({ response_action: 'errors', errors: choice.errors });
    return;
  }
  await ack();
  try {
    await context.access.setScope(jid, choice.scope);
    if (view.root_view_id) await client.views.update({ view_id: view.root_view_id, view: listView(context) });
  } catch (error) {
    logger.error(`Unable to change the channels of ${jid}`, error);
  }
};

const onButton =
  (context: BotCommandContext, act: (jid: string, args: ButtonArgs) => Promise<void>) => async (args: ButtonArgs) => {
    const { ack, body, action, client, logger } = args;
    await ack();
    try {
      if (!(await mayManage(context, body.user.id))) {
        await client.views.push({
          trigger_id: body.trigger_id,
          view: noticeView('Not allowed', await refusal(context, body.user.id)),
        });
        return;
      }
      await act(action.value ?? '', args);
    } catch (error) {
      logger.error(`Unable to handle ${action.action_id} for ${action.value}`, error);
      const message =
        error instanceof BotAccountError ? error.message : "Something went wrong. slackjaw's log has the details.";
      await settled(client.views.push({ trigger_id: body.trigger_id, view: noticeView('That didn’t work', message) }));
    }
  };

const refreshList = async (context: BotCommandContext, { body, client }: ButtonArgs) => {
  if (body.view?.id) await client.views.update({ view_id: body.view.id, view: listView(context) });
};

const register = (app: Pick<App, 'command' | 'view' | 'action'>, context: BotCommandContext) => {
  app.command(SLACKJAW_COMMAND, answerBotsCommand(context));
  app.view(BOT_VIEWS.create, submitCreate(context));
  app.view(BOT_VIEWS.channels, submitChannels(context));
  app.action<BlockAction<ButtonAction>>(
    BOT_ACTIONS.openCreate,
    onButton(context, async (_jid, { body, client }) => {
      if (!context.config || !context.accounts) throw new BotAccountError(FEATURE_OFF);
      await client.views.push({ trigger_id: body.trigger_id, view: createBotView(context.config.domain) });
    }),
  );
  app.action<BlockAction<ButtonAction>>(
    BOT_ACTIONS.channels,
    onButton(context, async (jid, { body, client }) => {
      const bot = context.access.get(jid);
      if (!bot) throw new BotAccountError(`${jid} isn't on the bot list any more.`);
      await client.views.push({ trigger_id: body.trigger_id, view: channelsView(bot) });
    }),
  );
  app.action<BlockAction<ButtonAction>>(
    BOT_ACTIONS.reset,
    onButton(context, async (jid, { body, client }) => {
      if (!context.accounts) throw new BotAccountError(FEATURE_OFF);
      const password = await context.accounts.resetPassword(jid);
      await client.views.push({ trigger_id: body.trigger_id, view: passwordView('Password reset', jid, password) });
    }),
  );
  app.action<BlockAction<ButtonAction>>(
    BOT_ACTIONS.remove,
    onButton(context, async (jid, args) => {
      if (context.access.get(jid)?.fromConfig) {
        throw new BotAccountError(`${jid} is set in XMPP_ROOM_MEMBERS. Take it out there and restart slackjaw.`);
      }
      await context.access.remove(jid);
      await refreshList(context, args);
    }),
  );
  app.action<BlockAction<ButtonAction>>(
    BOT_ACTIONS.delete,
    onButton(context, async (jid, args) => {
      if (!context.accounts) throw new BotAccountError(FEATURE_OFF);
      await context.accounts.delete(jid);
      await refreshList(context, args);
    }),
  );
};

export default { register };
