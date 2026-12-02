import assert from 'node:assert';
import { describe, it } from 'node:test';
import type { UploadedFile, ViewOutput } from '@slack/bolt';
import type { BotSummary } from '../../bridge/bot-access.js';
import {
  BOT_ACTIONS,
  botListView,
  channelsView,
  createBotView,
  passwordView,
  readChannelChoice,
  readCreateForm,
} from '../../bridge/bot-views.js';

type Values = ViewOutput['state']['values'];

const bridged = (channel: string) => channel !== 'C0UNBRIDGED';

const form = (fields: {
  username?: string;
  passwordMode?: string;
  password?: string;
  channelsMode?: string;
  channels?: string[];
  avatar?: Partial<UploadedFile>;
}): Values => ({
  username: { value: { type: 'plain_text_input', value: fields.username ?? 'pingbot' } },
  password_mode: {
    value: {
      type: 'radio_buttons',
      selected_option: { value: fields.passwordMode ?? 'generate', text: { type: 'plain_text', text: '' } },
    },
  },
  password: { value: { type: 'plain_text_input', value: fields.password ?? null } },
  channels_mode: {
    value: {
      type: 'radio_buttons',
      selected_option: { value: fields.channelsMode ?? 'all', text: { type: 'plain_text', text: '' } },
    },
  },
  channels: { value: { type: 'multi_conversations_select', selected_conversations: fields.channels ?? [] } },
  avatar: { value: { type: 'file_input', files: fields.avatar ? [fields.avatar as UploadedFile] : [] } },
});

const bot = (overrides: Partial<BotSummary> = {}): BotSummary => ({
  jid: 'pingbot@chat.example.org',
  scope: 'all',
  createdBySlackjaw: true,
  fromConfig: false,
  rooms: [],
  ...overrides,
});

type PlainBlock = { type: string; block_id?: string; element?: { type: string }; elements?: { action_id?: string }[] };

const plainBlocks = (view: { blocks: unknown[] }) => view.blocks as PlainBlock[];

const actionIdsOf = (view: ReturnType<typeof botListView>) =>
  plainBlocks(view).flatMap((block) =>
    block.type === 'actions' ? (block.elements ?? []).map((element) => element.action_id) : [],
  );

describe('createBotView', () => {
  it('asks for a username on the bot domain, a password, channels and an avatar', () => {
    const view = createBotView('chat.example.org');
    assert.equal(view.callback_id, 'slackjaw_bots_create');
    assert.deepEqual(
      plainBlocks(view).map((block) => [block.block_id, block.element?.type ?? block.type]),
      [
        ['username', 'plain_text_input'],
        ['password_mode', 'radio_buttons'],
        ['password', 'plain_text_input'],
        ['channels_mode', 'radio_buttons'],
        ['channels', 'multi_conversations_select'],
        ['avatar', 'file_input'],
      ],
    );
    assert.match(JSON.stringify(view.blocks[0]), /<username>@chat\.example\.org/);
    assert.match(JSON.stringify(view.blocks[1]), /"initial_option":\{"value":"generate"/);
    assert.match(JSON.stringify(view.blocks[5]), /"filetypes":\["png","jpg","jpeg","gif","webp"\],"max_files":1/);
  });
});

describe('readCreateForm', () => {
  it('reads a generated-password bot for every channel', () => {
    assert.deepEqual(readCreateForm(form({}), bridged), {
      request: { username: 'pingbot', password: undefined, scope: 'all', avatar: undefined },
    });
  });

  it('reads an own password, chosen channels and an avatar', () => {
    const avatar = { id: 'F1', size: 2048, filetype: 'png' };
    assert.deepEqual(
      readCreateForm(
        form({
          passwordMode: 'own',
          password: 'correct horse battery',
          channelsMode: 'only',
          channels: ['C1'],
          avatar,
        }),
        bridged,
      ),
      { request: { username: 'pingbot', password: 'correct horse battery', scope: ['C1'], avatar } },
    );
  });

  it('puts each problem on its own field', () => {
    assert.deepEqual(
      readCreateForm(
        form({
          username: 'Ping Bot',
          passwordMode: 'own',
          password: 'short',
          channelsMode: 'only',
          channels: [],
          avatar: { id: 'F1', size: 10, filetype: 'svg' },
        }),
        bridged,
      ),
      {
        errors: {
          username: 'Use lowercase letters only.',
          password: 'Use at least 12 characters.',
          channels: 'Choose at least one channel.',
          avatar: 'The avatar must be a PNG, JPEG, GIF or WebP image.',
        },
      },
    );
  });

  it('refuses a typed password unless "Set my own" is chosen', () => {
    assert.deepEqual(readCreateForm(form({ password: 'correct horse battery' }), bridged), {
      errors: { password: 'Choose "Set my own" to use this password, or clear it.' },
    });
  });
});

describe('readChannelChoice', () => {
  it('ignores chosen channels for all channels, and refuses channels slackjaw is not bridging', () => {
    assert.deepEqual(readChannelChoice(form({ channels: ['C0UNBRIDGED'] }), bridged), { scope: 'all' });
    assert.deepEqual(readChannelChoice(form({ channelsMode: 'only', channels: ['C1', 'C0UNBRIDGED'] }), bridged), {
      errors: { channels: "slackjaw isn't bridging <#C0UNBRIDGED>. Invite it there first." },
    });
  });
});

describe('passwordView', () => {
  it('shows the address and password once, with a warning to save it, and clears on close', () => {
    const view = passwordView('Bot created', 'pingbot@chat.example.org', 'p4ss`*word_', ['A note']);
    assert.equal(view.clear_on_close, true);
    assert.equal(view.submit, undefined);
    const json = JSON.stringify(view.blocks);
    assert.match(json, /"rich_text_preformatted","elements":\[\{"type":"text","text":"pingbot@chat\.example\.org"\}\]/);
    assert.match(json, /"rich_text_preformatted","elements":\[\{"type":"text","text":"p4ss`\*word_"\}\]/);
    assert.match(json, /Save this password now/);
    assert.match(json, /A note/);
  });
});

describe('botListView', () => {
  it('offers every action on a bot slackjaw created', () => {
    assert.deepEqual(actionIdsOf(botListView([bot()], true)), [
      BOT_ACTIONS.channels,
      BOT_ACTIONS.reset,
      BOT_ACTIONS.remove,
      BOT_ACTIONS.delete,
    ]);
  });

  it('never offers to reset or delete an account slackjaw did not create', () => {
    assert.deepEqual(actionIdsOf(botListView([bot({ createdBySlackjaw: false })], true)), [
      BOT_ACTIONS.channels,
      BOT_ACTIONS.remove,
    ]);
  });

  it('leaves bots from XMPP_ROOM_MEMBERS to the config', () => {
    const view = botListView([bot({ createdBySlackjaw: false, fromConfig: true })], true);
    assert.deepEqual(actionIdsOf(view), []);
    assert.match(JSON.stringify(view.blocks), /Set in XMPP_ROOM_MEMBERS/);
  });

  it('describes each bot’s channels and says when there are none', () => {
    assert.match(JSON.stringify(botListView([bot({ scope: ['C1', 'G2'] })], true).blocks), /<#C1>, <#G2>/);
    assert.match(JSON.stringify(botListView([], true).blocks), /No bots yet/);
  });

  it('stays under Slack’s 100 blocks', () => {
    const many = Array.from({ length: 60 }, (_, index) => bot({ jid: `bot${index}@chat.example.org` }));
    const view = botListView(many, true);
    assert.ok(view.blocks.length <= 100);
    assert.match(JSON.stringify(view.blocks.at(-1)), /And 30 more/);
  });
});

describe('channelsView', () => {
  it('starts from the bot’s current channels', () => {
    const view = channelsView(bot({ scope: ['C1'] }));
    assert.equal(view.private_metadata, 'pingbot@chat.example.org');
    assert.match(JSON.stringify(view.blocks), /"initial_option":\{"value":"only"/);
    assert.match(JSON.stringify(view.blocks), /"initial_conversations":\["C1"\]/);
  });
});
