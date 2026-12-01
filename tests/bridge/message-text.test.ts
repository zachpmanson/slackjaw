import assert from 'node:assert';
import { describe, it } from 'node:test';
import { slackToXmpp } from '../../bridge/mentions.js';
import { renderAttachment, renderBlocks, slackMessageText } from '../../bridge/message-text.js';

const NO_NAMES = { users: new Map(), channels: new Map() };

const asXmpp = (text: string) => slackToXmpp(text, NO_NAMES).body;

describe('slackMessageText', () => {
  it('keeps a person’s text, not the rich text blocks Slack adds beside it', () => {
    const message = {
      text: 'ship it *now*',
      blocks: [
        {
          type: 'rich_text',
          elements: [{ type: 'rich_text_section', elements: [{ type: 'text', text: 'something else' }] }],
        },
      ],
    };
    assert.equal(slackMessageText(message), 'ship it *now*');
  });

  it('reads a GitHub-style attachment with an empty text', () => {
    const message = {
      text: '',
      attachments: [
        {
          fallback: '[zachpmanson/slackjaw] Pull request opened: #12 Relay other bots',
          color: '#36a64f',
          pretext: 'Pull request opened by <https://github.com/zachpmanson|zachpmanson>',
          title: '#12 Relay other bots & blocks',
          title_link: 'https://github.com/zachpmanson/slackjaw/pull/12',
          text: 'Closes #10. Skips only `slackjaw` itself.',
          fields: [
            { title: 'Reviewers', value: 'alice', short: true },
            { title: 'Labels', value: 'enhancement', short: true },
          ],
          footer: 'GitHub',
        },
      ],
    };
    assert.equal(
      asXmpp(slackMessageText(message)),
      [
        'Pull request opened by zachpmanson (https://github.com/zachpmanson)',
        '#12 Relay other bots & blocks (https://github.com/zachpmanson/slackjaw/pull/12)',
        'Closes #10. Skips only `slackjaw` itself.',
        'Reviewers: alice',
        'Labels: enhancement',
      ].join('\n'),
    );
  });

  it('reads a Jira-style attachment, with its author and a mention in a field', () => {
    const message = {
      text: '',
      attachments: [
        {
          fallback: 'Alice created PROJ-7: Login fails on Safari',
          author_name: 'Alice',
          title: 'PROJ-7: Login fails on Safari',
          title_link: 'https://example.atlassian.net/browse/PROJ-7',
          text: 'Status: *To Do*',
          fields: [
            { title: 'Priority', value: 'High' },
            { title: 'Assignee', value: '<@U0BOB>' },
          ],
        },
      ],
    };
    const users = new Map([['U0BOB', { nick: 'Bob', jid: 'bob@user.example.org' }]]);
    const { body, mentions } = slackToXmpp(slackMessageText(message), { users, channels: new Map() });
    assert.equal(
      body,
      [
        'Alice',
        'PROJ-7: Login fails on Safari (https://example.atlassian.net/browse/PROJ-7)',
        'Status: *To Do*',
        'Priority: High',
        'Assignee: @Bob',
      ].join('\n'),
    );
    assert.deepEqual(
      mentions.map(({ jid }) => jid),
      ['bob@user.example.org'],
    );
  });

  it('reads a Block Kit message instead of its notification text', () => {
    const message = {
      text: 'Deploy finished',
      blocks: [
        { type: 'header', text: { type: 'plain_text', text: 'Deploy finished', emoji: true } },
        {
          type: 'section',
          text: { type: 'mrkdwn', text: '*api* is live on `prod` :tada:' },
          fields: [
            { type: 'mrkdwn', text: '*Commit*\n<https://github.com/acme/api/commit/abc123|abc123>' },
            { type: 'plain_text', text: 'Took 3m < 5m' },
          ],
          accessory: {
            type: 'button',
            text: { type: 'plain_text', text: 'Logs' },
            url: 'https://ci.example.org/runs/42',
          },
        },
        { type: 'divider' },
        {
          type: 'context',
          elements: [
            { type: 'image', image_url: 'https://example.org/bot.png', alt_text: 'bot' },
            { type: 'mrkdwn', text: 'Triggered by <@U0ALICE>' },
          ],
        },
        {
          type: 'actions',
          elements: [
            { type: 'button', text: { type: 'plain_text', text: 'Roll back' }, action_id: 'rollback' },
            {
              type: 'button',
              text: { type: 'plain_text', text: 'Open dashboard' },
              url: 'https://grafana.example.org/d/1',
            },
          ],
        },
      ],
    };
    assert.equal(
      asXmpp(slackMessageText(message)),
      [
        'Deploy finished',
        '*api* is live on `prod` 🎉',
        '*Commit*',
        'abc123 (https://github.com/acme/api/commit/abc123)',
        'Took 3m < 5m',
        'Logs (https://ci.example.org/runs/42)',
        'Triggered by @U0ALICE',
        'Open dashboard (https://grafana.example.org/d/1)',
      ].join('\n'),
    );
  });

  it('falls back to the text when the blocks have nothing readable', () => {
    const message = { text: 'Approve the request?', blocks: [{ type: 'divider' }, { type: 'input' }] };
    assert.equal(slackMessageText(message), 'Approve the request?');
  });

  it('drops a text that only repeats an attachment’s fallback', () => {
    const message = {
      text: 'Build #42 passed',
      attachments: [{ fallback: 'Build #42 passed', title: 'Build #42', text: 'passed in 2m' }],
    };
    assert.equal(slackMessageText(message), 'Build #42\npassed in 2m');
  });

  it('keeps a text that adds to its attachments', () => {
    const message = { text: 'New alert', attachments: [{ fallback: 'CPU high', title: 'CPU high on web-1' }] };
    assert.equal(slackMessageText(message), 'New alert\nCPU high on web-1');
  });

  it('uses an attachment’s fallback when it has nothing else', () => {
    assert.equal(slackMessageText({ text: '', attachments: [{ fallback: 'Build #42 passed' }] }), 'Build #42 passed');
  });

  it('reads the blocks inside an attachment', () => {
    const attachment = {
      fallback: 'ignored',
      blocks: [{ type: 'section', text: { type: 'mrkdwn', text: 'Incident *resolved*' } }],
    };
    assert.equal(renderAttachment(attachment), 'Incident *resolved*');
  });

  it('is empty for a message with nothing readable', () => {
    assert.equal(slackMessageText({ text: '', blocks: [{ type: 'divider' }] }), '');
  });
});

describe('renderBlocks rich text', () => {
  it('reads rich text with styles, links, mentions, lists, code and quotes', () => {
    const blocks = [
      {
        type: 'rich_text',
        elements: [
          {
            type: 'rich_text_section',
            elements: [
              { type: 'text', text: 'Release ' },
              { type: 'text', text: 'v2', style: { bold: true } },
              { type: 'text', text: ' for ' },
              { type: 'user', user_id: 'U0ALICE' },
              { type: 'text', text: ' in ' },
              { type: 'channel', channel_id: 'C0OPS' },
              { type: 'text', text: ' ' },
              { type: 'emoji', name: 'rocket' },
              { type: 'text', text: ': ' },
              { type: 'link', url: 'https://example.org/notes', text: 'notes' },
              { type: 'text', text: '\n' },
            ],
          },
          {
            type: 'rich_text_list',
            style: 'ordered',
            indent: 0,
            elements: [
              { type: 'rich_text_section', elements: [{ type: 'text', text: 'a < b' }] },
              { type: 'rich_text_section', elements: [{ type: 'text', text: 'run', style: { code: true } }] },
            ],
          },
          { type: 'rich_text_preformatted', elements: [{ type: 'text', text: 'make test' }] },
          { type: 'rich_text_quote', elements: [{ type: 'text', text: 'quoted\nlines' }] },
        ],
      },
    ];
    assert.equal(
      renderBlocks(blocks),
      [
        'Release *v2* for <@U0ALICE> in <#C0OPS> :rocket:: <https://example.org/notes|notes>',
        '1. a &lt; b',
        '2. `run`',
        '```\nmake test\n```',
        '> quoted\n> lines',
      ].join('\n'),
    );
  });

  it('is used when a bot posts rich text with no text', () => {
    const message = {
      text: '',
      blocks: [
        { type: 'rich_text', elements: [{ type: 'rich_text_section', elements: [{ type: 'text', text: 'hello' }] }] },
      ],
    };
    assert.equal(slackMessageText(message), 'hello');
  });
});
