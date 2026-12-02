import type { types, UploadedFile, ViewOutput } from '@slack/bolt';
import type { BotSummary } from './bot-access.js';
import { avatarFileProblem, BOT_AVATAR_FILETYPES, MAX_BOT_AVATAR_BYTES } from './bot-avatars.js';
import { checkPassword, checkUsername, MAX_USERNAME_LENGTH, MIN_PASSWORD_LENGTH } from './bot-names.js';
import type { BotScope } from './bot-store.js';
import { formatBytes } from './downloads.js';

type ModalView = types.ModalView;
type KnownBlock = types.KnownBlock;
type Values = ViewOutput['state']['values'];

export const BOT_VIEWS = {
  create: 'slackjaw_bots_create',
  channels: 'slackjaw_bots_channels',
  list: 'slackjaw_bots_list',
} as const;

export const BOT_ACTIONS = {
  openCreate: 'slackjaw_bots_open_create',
  channels: 'slackjaw_bots_channels',
  reset: 'slackjaw_bots_reset',
  remove: 'slackjaw_bots_remove',
  delete: 'slackjaw_bots_delete',
} as const;

export const BLOCKS = {
  username: 'username',
  passwordMode: 'password_mode',
  password: 'password',
  channelsMode: 'channels_mode',
  channels: 'channels',
  avatar: 'avatar',
} as const;

const VALUE = 'value';
const MAX_LISTED_BOTS = 30;

const text = (value: string) => ({ type: 'plain_text' as const, text: value });
const mrkdwn = (value: string) => ({ type: 'mrkdwn' as const, text: value });
const option = (value: string, label: string) => ({ value, text: text(label) });

const GENERATE = option('generate', 'Generate a strong password');
const OWN = option('own', 'Set my own');
const ALL = option('all', 'All bridged channels');
const ONLY = option('only', 'Only these channels');

const preformatted = (value: string): KnownBlock => ({
  type: 'rich_text',
  elements: [{ type: 'rich_text_preformatted', elements: [{ type: 'text', text: value }] }],
});

const channelBlocks = (scope: BotScope = 'all'): KnownBlock[] => [
  {
    type: 'input',
    block_id: BLOCKS.channelsMode,
    label: text('Channels'),
    element: {
      type: 'radio_buttons',
      action_id: VALUE,
      options: [ALL, ONLY],
      initial_option: scope === 'all' ? ALL : ONLY,
    },
  },
  {
    type: 'input',
    block_id: BLOCKS.channels,
    optional: true,
    label: text('Only these channels'),
    hint: text('Used with "Only these channels". slackjaw must be in each one.'),
    element: {
      type: 'multi_conversations_select',
      action_id: VALUE,
      placeholder: text('Choose channels'),
      filter: { include: ['public', 'private'], exclude_bot_users: true, exclude_external_shared_channels: true },
      ...(scope !== 'all' && scope.length > 0 ? { initial_conversations: scope } : {}),
    },
  },
];

export const createBotView = (domain: string): ModalView => ({
  type: 'modal',
  callback_id: BOT_VIEWS.create,
  title: text('Create an XMPP bot'),
  submit: text('Create'),
  close: text('Cancel'),
  blocks: [
    {
      type: 'input',
      block_id: BLOCKS.username,
      label: text('Username'),
      hint: text(
        `The bot will be <username>@${domain}. Lowercase letters, digits, dots, hyphens and underscores, up to ${MAX_USERNAME_LENGTH}.`,
      ),
      element: {
        type: 'plain_text_input',
        action_id: VALUE,
        max_length: MAX_USERNAME_LENGTH,
        placeholder: text('pingbot'),
      },
    },
    {
      type: 'input',
      block_id: BLOCKS.passwordMode,
      label: text('Password'),
      element: { type: 'radio_buttons', action_id: VALUE, options: [GENERATE, OWN], initial_option: GENERATE },
    },
    {
      type: 'input',
      block_id: BLOCKS.password,
      optional: true,
      label: text('Your password'),
      hint: text(`Used with "Set my own". At least ${MIN_PASSWORD_LENGTH} characters. Slack shows it as you type.`),
      element: { type: 'plain_text_input', action_id: VALUE },
    },
    ...channelBlocks(),
    {
      type: 'input',
      block_id: BLOCKS.avatar,
      optional: true,
      label: text('Avatar'),
      hint: text(`PNG, JPEG, GIF or WebP, up to ${formatBytes(MAX_BOT_AVATAR_BYTES)}.`),
      element: { type: 'file_input', action_id: VALUE, filetypes: BOT_AVATAR_FILETYPES, max_files: 1 },
    },
  ],
});

export const channelsView = (bot: BotSummary): ModalView => ({
  type: 'modal',
  callback_id: BOT_VIEWS.channels,
  private_metadata: bot.jid,
  title: text('Bot channels'),
  submit: text('Save'),
  close: text('Cancel'),
  blocks: [
    { type: 'section', text: mrkdwn(`Which bridged channels can *${bot.jid}* read?`) },
    ...channelBlocks(bot.scope),
  ],
});

export const passwordView = (title: string, jid: string, password: string, notes: string[] = []): ModalView => ({
  type: 'modal',
  title: text(title),
  close: text('Done'),
  clear_on_close: true,
  blocks: [
    { type: 'section', text: mrkdwn('*Address*') },
    preformatted(jid),
    { type: 'section', text: mrkdwn('*Password*') },
    preformatted(password),
    {
      type: 'context',
      elements: [
        mrkdwn(":warning: Save this password now. slackjaw doesn't keep it, and this is the only time it is shown."),
      ],
    },
    ...notes.map((note): KnownBlock => ({ type: 'context', elements: [mrkdwn(note)] })),
  ],
});

export const noticeView = (title: string, message: string): ModalView => ({
  type: 'modal',
  title: text(title),
  close: text('Close'),
  blocks: [{ type: 'section', text: mrkdwn(message) }],
});

export const describeScope = (scope: BotScope): string => {
  if (scope === 'all') return 'All bridged channels';
  if (scope.length === 0) return 'No channels';
  return scope.map((channel) => `<#${channel}>`).join(', ');
};

const describeOrigin = (bot: BotSummary): string => {
  if (bot.fromConfig) return 'Set in XMPP_ROOM_MEMBERS';
  return bot.createdBySlackjaw ? 'Created by slackjaw' : 'Existing account';
};

const confirm = (title: string, body: string, yes: string) => ({
  title: text(title),
  text: mrkdwn(body),
  confirm: text(yes),
  deny: text('Cancel'),
  style: 'danger' as const,
});

const botButtons = (bot: BotSummary) => [
  ...(bot.fromConfig
    ? []
    : [{ type: 'button' as const, action_id: BOT_ACTIONS.channels, value: bot.jid, text: text('Change channels') }]),
  ...(bot.createdBySlackjaw
    ? [
        {
          type: 'button' as const,
          action_id: BOT_ACTIONS.reset,
          value: bot.jid,
          text: text('Reset password'),
          confirm: confirm('Reset password?', `*${bot.jid}* will need the new password to sign in.`, 'Reset'),
        },
      ]
    : []),
  ...(bot.fromConfig
    ? []
    : [
        {
          type: 'button' as const,
          action_id: BOT_ACTIONS.remove,
          value: bot.jid,
          text: text('Remove access'),
          confirm: confirm(
            'Remove access?',
            `*${bot.jid}* will leave every bridged room slackjaw let it into.`,
            'Remove',
          ),
        },
      ]),
  ...(bot.createdBySlackjaw
    ? [
        {
          type: 'button' as const,
          action_id: BOT_ACTIONS.delete,
          value: bot.jid,
          style: 'danger' as const,
          text: text('Delete account'),
          confirm: confirm('Delete account?', `This deletes the XMPP account *${bot.jid}* and its data.`, 'Delete'),
        },
      ]
    : []),
];

const botBlocks = (bot: BotSummary): KnownBlock[] => {
  const buttons = botButtons(bot);
  return [
    { type: 'section', text: mrkdwn(`*${bot.jid}*\n${describeScope(bot.scope)}\n_${describeOrigin(bot)}_`) },
    ...(buttons.length > 0 ? [{ type: 'actions' as const, elements: buttons }] : []),
  ];
};

export const botListView = (bots: BotSummary[], canCreate: boolean): ModalView => {
  const shown = bots.slice(0, MAX_LISTED_BOTS);
  return {
    type: 'modal',
    callback_id: BOT_VIEWS.list,
    title: text('XMPP bots'),
    close: text('Close'),
    blocks: [
      {
        type: 'section',
        text: mrkdwn('XMPP accounts that slackjaw lets into bridged rooms.'),
        ...(canCreate
          ? { accessory: { type: 'button', action_id: BOT_ACTIONS.openCreate, text: text('Create a bot') } }
          : {}),
      },
      { type: 'divider' },
      ...(bots.length === 0 ? [{ type: 'section' as const, text: mrkdwn('No bots yet.') }] : shown.flatMap(botBlocks)),
      ...(bots.length > shown.length
        ? [
            {
              type: 'context' as const,
              elements: [mrkdwn(`And ${bots.length - shown.length} more. Use \`/slackjaw bots remove\` for those.`)],
            },
          ]
        : []),
    ],
  };
};

export type ChannelChoice = { scope: BotScope } | { errors: Record<string, string> };

export const readChannelChoice = (values: Values, isBridged: (channelId: string) => boolean): ChannelChoice => {
  const mode = values[BLOCKS.channelsMode]?.[VALUE]?.selected_option?.value;
  if (mode !== 'only') return { scope: 'all' };
  const channels = values[BLOCKS.channels]?.[VALUE]?.selected_conversations ?? [];
  if (channels.length === 0) return { errors: { [BLOCKS.channels]: 'Choose at least one channel.' } };
  const unbridged = channels.filter((channel) => !isBridged(channel));
  if (unbridged.length > 0) {
    return {
      errors: {
        [BLOCKS.channels]: `slackjaw isn't bridging ${unbridged.map((channel) => `<#${channel}>`).join(', ')}. Invite it there first.`,
      },
    };
  }
  return { scope: channels };
};

export type CreateRequest = {
  username: string;
  password?: string;
  scope: BotScope;
  avatar?: UploadedFile;
};

export type CreateForm = { request: CreateRequest } | { errors: Record<string, string> };

export const readCreateForm = (values: Values, isBridged: (channelId: string) => boolean): CreateForm => {
  const errors: Record<string, string> = {};
  const username = checkUsername(values[BLOCKS.username]?.[VALUE]?.value ?? '');
  if (!username.ok) errors[BLOCKS.username] = username.problem;
  const ownPassword = values[BLOCKS.passwordMode]?.[VALUE]?.selected_option?.value === 'own';
  const typed = values[BLOCKS.password]?.[VALUE]?.value ?? '';
  let password: string | undefined;
  if (ownPassword) {
    const checked = checkPassword(typed);
    if (checked.ok) password = checked.value;
    else errors[BLOCKS.password] = checked.problem;
  } else if (typed) {
    errors[BLOCKS.password] = 'Choose "Set my own" to use this password, or clear it.';
  }
  const channels = readChannelChoice(values, isBridged);
  if ('errors' in channels) Object.assign(errors, channels.errors);
  const avatar = values[BLOCKS.avatar]?.[VALUE]?.files?.[0];
  const avatarProblem = avatar && avatarFileProblem(avatar);
  if (avatarProblem) errors[BLOCKS.avatar] = avatarProblem;
  if (Object.keys(errors).length > 0 || !username.ok || 'errors' in channels) return { errors };
  return { request: { username: username.value, password, scope: channels.scope, avatar } };
};
