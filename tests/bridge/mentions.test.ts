import assert from 'node:assert';
import { describe, it } from 'node:test';
import { slackMentionIds, slackToXmpp, xmppToSlack } from '../../bridge/mentions.js';

const ZACH = { nick: 'Zach', jid: 'zach@user.slack.example.org' };
const NAMES = {
  users: new Map([['U1', ZACH]]),
  channels: new Map([['C1', 'general']]),
};

describe('slackMentionIds', () => {
  it('finds the users and channels a message mentions', () => {
    assert.deepEqual(slackMentionIds('hi <@U1> and <@U2|bob>, see <#C1> and <#C2|random>, <!here>'), {
      users: ['U1', 'U2'],
      channels: ['C1', 'C2'],
    });
  });
});

describe('slackToXmpp', () => {
  it('writes a user mention as their nick, with a reference to their address', () => {
    assert.deepEqual(slackToXmpp('hi <@U1>!', NAMES), {
      body: 'hi @Zach!',
      mentions: [{ begin: 3, end: 8, jid: ZACH.jid }],
    });
  });

  it('counts reference positions in characters, not UTF-16 units', () => {
    assert.deepEqual(slackToXmpp('🎉 <@U1>', NAMES).mentions, [{ begin: 2, end: 7, jid: ZACH.jid }]);
  });

  it('falls back to the label or ID for users it does not know', () => {
    assert.equal(slackToXmpp('<@U2|bob> <@U3>', NAMES).body, '@bob @U3');
  });

  it('writes channels, broadcasts and user groups as plain text', () => {
    assert.equal(
      slackToXmpp('<#C1> <#C2|random> <#C3> <!here> <!channel> <!subteam^S1|@eng>', NAMES).body,
      '#general #random #C3 @here @channel @eng',
    );
  });

  it('writes links as the label and the address', () => {
    assert.equal(
      slackToXmpp('<https://a.b/c?x=1&amp;y=2|the doc> <https://a.b> <mailto:z@a.b|z@a.b>', NAMES).body,
      'the doc (https://a.b/c?x=1&y=2) https://a.b mailto:z@a.b',
    );
  });

  it('decodes escaped text around markup', () => {
    assert.equal(slackToXmpp('a &lt; b <@U1> &amp;&amp; c', NAMES).body, 'a < b @Zach && c');
  });
});

describe('xmppToSlack', () => {
  const USERS = {
    byNick: new Map([
      ['Zach', 'U1'],
      ['Zach M', 'U2'],
      ['Alice_', 'U3'],
    ]),
    byJid: new Map([['zach@user.slack.example.org', 'U1']]),
  };

  it('turns a message addressed to a Slack person into a Slack mention', () => {
    assert.equal(xmppToSlack('Zach: lunch?', [], USERS), '<@U1>: lunch?');
    assert.equal(xmppToSlack('Alice_, hi', [], USERS), '<@U3>, hi');
  });

  it('turns @nick into a Slack mention, preferring the longest nick', () => {
    assert.equal(xmppToSlack('ask @Zach M or @Zach.', [], USERS), 'ask <@U2> or <@U1>.');
  });

  it('leaves nicks that are part of a longer word alone', () => {
    assert.equal(xmppToSlack('@Zachary and Zachary: hi', [], USERS), '@Zachary and Zachary: hi');
  });

  it('uses XEP-0372 references to Slack people', () => {
    assert.equal(
      xmppToSlack('🎉 hey you', [{ begin: 2, end: 5, jid: 'zach@user.slack.example.org/slackjaw' }], USERS),
      '🎉 <@U1> you',
    );
  });

  it('ignores references to people who are not on Slack', () => {
    assert.equal(xmppToSlack('hey bob', [{ begin: 4, end: 7, jid: 'bob@chat.example.org' }], USERS), 'hey bob');
  });

  it('never pings the whole Slack channel, and escapes the rest', () => {
    assert.equal(xmppToSlack('@here <b> & @channel', [], USERS), '@here &lt;b&gt; &amp; @channel');
  });
});
