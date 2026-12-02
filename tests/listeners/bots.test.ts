import assert from 'node:assert';
import { describe, it } from 'node:test';
import { BotAccess } from '../../bridge/bot-access.js';
import { BotAccounts } from '../../bridge/bot-accounts.js';
import { emptyBotState } from '../../bridge/bot-store.js';
import type { BotAdminConfig } from '../../bridge/config.js';
import type { XmppAdminApi } from '../../bridge/xmpp-admin-api.js';
import {
  answerBotsCommand,
  type BotCommandContext,
  FEATURE_OFF,
  NOT_ALLOWED,
  notAllowedMessage,
  submitCreate,
} from '../../listeners/commands/bots.js';

const silent = { info: () => {}, warn: () => {}, error: () => {} };
const CONFIG: BotAdminConfig = {
  domain: 'chat.example.org',
  allowedDomains: new Set(['chat.example.org']),
  admins: new Set(['U0LISTED']),
  api: { url: 'http://127.0.0.1:5280/api', user: 'api@chat.example.org', password: 'x' },
};

const setUp = ({ config }: { config?: BotAdminConfig } = { config: CONFIG }) => {
  const grants: string[] = [];
  const members = new Map<string, 'member'>();
  const access = new BotAccess(emptyBotState(), {
    rooms: {
      affiliationsIn: async () => new Map(members),
      grant: async (room, jid, affiliation) => {
        grants.push(`${affiliation} ${room} ${jid}`);
        if (affiliation === 'member') members.set(jid, affiliation);
        else members.delete(jid);
      },
      inviteThroughRoom: async () => {},
    },
    bridges: {
      bridgeOf: (channel) =>
        channel === 'C0GENERAL'
          ? { room: 'general@muc.example.org', channelName: 'general', isPrivate: false }
          : undefined,
      activeChannels: () => ['C0GENERAL'],
    },
    save: async () => {},
    notify: async () => {},
    logger: silent,
  });
  const registered: string[] = [];
  const api: XmppAdminApi = {
    register: async (user, host, password) => {
      registered.push(`${user}@${host} ${password}`);
    },
    unregister: async () => {},
    changePassword: async () => {},
    setPhoto: async () => {},
  };
  const context: BotCommandContext = {
    config,
    access,
    accounts: config
      ? new BotAccounts({
          api,
          access,
          domain: config.domain,
          downloadAvatar: async () => ({ kind: 'too-large' }),
          logger: silent,
          generate: () => 'generated-password-0123456789',
        })
      : undefined,
    bridges: { roomFor: (channel) => (channel === 'C0GENERAL' ? 'general@muc.example.org' : undefined) },
    lookupUser: async (userId) => (userId === 'U0ADMIN' ? { isAdmin: true } : { isAdmin: false, isOwner: false }),
    listWorkspaceAdmins: async () => ['U0ADMIN'],
    tellUser: async () => {},
  };
  const replies: string[] = [];
  const opened: unknown[] = [];
  const logs: unknown[] = [];
  const logger = { ...silent, error: (...messages: unknown[]) => logs.push(messages) };
  const client = {
    views: {
      open: async (request: unknown) => {
        opened.push(request);
        return { ok: true };
      },
    },
  };
  const runCommand = (text: string, user = 'U0ADMIN', channel = 'C0GENERAL') =>
    answerBotsCommand(context)({
      command: { text, user_id: user, channel_id: channel, trigger_id: 'T1' },
      ack: async () => {},
      respond: async ({ text: reply }: { text: string }) => {
        replies.push(reply);
      },
      client,
      logger,
    } as never);
  return { access, context, replies, opened, grants, registered, logs, runCommand };
};

describe('/slackjaw bots', () => {
  it('says the feature is off when the bot settings are unset', async () => {
    const { replies, opened, runCommand } = setUp({});
    await runCommand('bots create');
    assert.deepEqual(replies, [FEATURE_OFF]);
    assert.deepEqual(opened, []);
  });

  it('refuses people who are not workspace admins or owners, naming whom to ask', async () => {
    const { replies, opened, access, runCommand } = setUp();
    await runCommand('bots create', 'U0MEMBER');
    await runCommand('bots add pingbot@chat.example.org', 'U0MEMBER');
    const refusal = `${NOT_ALLOWED} Ask <@U0LISTED>, <@U0ADMIN>.`;
    assert.deepEqual(replies, [refusal, refusal]);
    assert.deepEqual(opened, []);
    assert.deepEqual(access.list(), []);
  });

  it('lets SLACKJAW_BOT_ADMINS users in', async () => {
    const { opened, runCommand } = setUp();
    await runCommand('bots', 'U0LISTED');
    assert.equal((opened[0] as { view: { callback_id: string } }).view.callback_id, 'slackjaw_bots_list');
  });

  it('opens the create modal with the trigger', async () => {
    const { opened, runCommand } = setUp();
    await runCommand('bots create');
    assert.equal((opened[0] as { trigger_id: string }).trigger_id, 'T1');
    assert.equal((opened[0] as { view: { callback_id: string } }).view.callback_id, 'slackjaw_bots_create');
  });

  it('adds an existing account to this channel only, or to every channel', async () => {
    const { replies, access, grants, runCommand } = setUp();
    await runCommand('bots add pingbot@chat.example.org here');
    assert.deepEqual(access.get('pingbot@chat.example.org')?.scope, ['C0GENERAL']);
    await runCommand('bots add pingbot@chat.example.org');
    assert.equal(access.get('pingbot@chat.example.org')?.scope, 'all');
    assert.deepEqual(grants, ['member general@muc.example.org pingbot@chat.example.org']);
    assert.deepEqual(replies, [
      'pingbot@chat.example.org can now read this channel through the XMPP bridge.',
      'pingbot@chat.example.org now has access to every bridged channel. It gets an invite to each room.',
    ]);
  });

  it('refuses bots on other domains and channels that are not bridged', async () => {
    const { replies, runCommand } = setUp();
    await runCommand('bots add pingbot@evil.example.com');
    await runCommand('bots add pingbot@chat.example.org here', 'U0ADMIN', 'C0ELSEWHERE');
    assert.deepEqual(replies, [
      'Bots must be on chat.example.org, not evil.example.com.',
      "This channel isn't bridged to XMPP, so there is no room to add the bot to.",
    ]);
  });

  it('takes access away, and leaves config bots to the config', async () => {
    const { replies, access, runCommand } = setUp();
    await access.setScope('pingbot@chat.example.org', 'all');
    await access.seed(['configured@chat.example.org']);
    await runCommand('bots remove pingbot@chat.example.org');
    await runCommand('bots remove configured@chat.example.org');
    await runCommand('bots remove nobody@chat.example.org');
    assert.equal(access.get('pingbot@chat.example.org'), undefined);
    assert.deepEqual(replies, [
      'pingbot@chat.example.org no longer has access to the bridged rooms slackjaw let it into.',
      'configured@chat.example.org is set in XMPP_ROOM_MEMBERS. Take it out there and restart slackjaw.',
      "nobody@chat.example.org isn't on the bot list.",
    ]);
  });
});

describe('create bot modal submission', () => {
  const values = (username: string) => ({
    username: { value: { type: 'plain_text_input', value: username } },
    password_mode: { value: { type: 'radio_buttons', selected_option: { value: 'generate' } } },
    password: { value: { type: 'plain_text_input', value: null } },
    channels_mode: { value: { type: 'radio_buttons', selected_option: { value: 'all' } } },
    channels: { value: { type: 'multi_conversations_select', selected_conversations: [] } },
    avatar: { value: { type: 'file_input', files: [] } },
  });

  const submit = async (context: BotCommandContext, username: string, user = 'U0ADMIN') => {
    const acks: unknown[] = [];
    await submitCreate(context)({
      ack: async (response?: unknown) => {
        acks.push(response);
      },
      body: { user: { id: user } },
      view: { state: { values: values(username) } },
      client: {},
      logger: silent,
    } as never);
    return acks;
  };

  it('registers the account and shows its password once in the modal', async () => {
    const { context, registered, access } = setUp();
    const [ack] = (await submit(context, 'pingbot')) as { response_action: string; view: { blocks: unknown[] } }[];
    assert.deepEqual(registered, ['pingbot@chat.example.org generated-password-0123456789']);
    assert.equal(ack.response_action, 'update');
    assert.match(JSON.stringify(ack.view.blocks), /generated-password-0123456789/);
    assert.equal(access.get('pingbot@chat.example.org')?.createdBySlackjaw, true);
  });

  it('shows field errors without registering anything', async () => {
    const { context, registered } = setUp();
    assert.deepEqual(await submit(context, 'Bad Name'), [
      { response_action: 'errors', errors: { username: 'Use lowercase letters only.' } },
    ]);
    assert.deepEqual(registered, []);
  });

  it('refuses a submission from someone who may not manage bots', async () => {
    const { context, registered } = setUp();
    assert.deepEqual(await submit(context, 'pingbot', 'U0MEMBER'), [
      { response_action: 'errors', errors: { username: NOT_ALLOWED } },
    ]);
    assert.deepEqual(registered, []);
  });
});

describe('notAllowedMessage', () => {
  it('names each manager once, never the person asking', () => {
    assert.equal(notAllowedMessage(['U0A', 'U0B', 'U0A', 'U0ME'], 'U0ME'), `${NOT_ALLOWED} Ask <@U0A>, <@U0B>.`);
  });

  it('names at most ten and counts the rest', () => {
    const managers = Array.from({ length: 12 }, (_, index) => `U0${index}`);
    const message = notAllowedMessage(managers, 'U0ME');
    assert.ok(message.includes('<@U09>'));
    assert.ok(!message.includes('<@U010>'));
    assert.ok(message.endsWith(', or one of 2 more.'));
  });

  it('falls back to the plain refusal when there is no one else to ask', () => {
    assert.equal(notAllowedMessage(['U0ME'], 'U0ME'), NOT_ALLOWED);
    assert.equal(notAllowedMessage([], 'U0ME'), NOT_ALLOWED);
  });
});
