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
      groups: [],
      broadcast: true,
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

describe('broadcasts, user groups and dates from Slack', () => {
  const ROOM = 'general@muc.slack.example.org';
  const ALICE = 'alice@chat.example.org';
  const GUEST = `${ROOM}/guest`;
  const BOB_PUPPET = 'bob@user.slack.example.org';
  const WITH_ROOM = {
    ...NAMES,
    everyone: [ALICE, GUEST],
    groups: new Map([['S1', { handle: 'eng', jids: [ZACH.jid, BOB_PUPPET] }]]),
    dates: { timeZone: 'Australia/Perth', now: () => new Date('2020-01-01T00:00:00Z') },
  };

  it('keeps @here, @channel and @everyone, and references every person in the room from each', () => {
    assert.deepEqual(slackToXmpp('🎉 <!here> and <!channel|@channel>', WITH_ROOM), {
      body: '🎉 @here and @channel',
      mentions: [
        { begin: 2, end: 7, jid: ALICE },
        { begin: 2, end: 7, jid: GUEST },
        { begin: 12, end: 20, jid: ALICE },
        { begin: 12, end: 20, jid: GUEST },
      ],
    });
  });

  it('keeps a user group handle, and references its members in the room', () => {
    assert.deepEqual(slackToXmpp('ping <!subteam^S1|@eng> <!subteam^S1>', WITH_ROOM), {
      body: 'ping @eng @eng',
      mentions: [
        { begin: 5, end: 9, jid: ZACH.jid },
        { begin: 5, end: 9, jid: BOB_PUPPET },
        { begin: 10, end: 14, jid: ZACH.jid },
        { begin: 10, end: 14, jid: BOB_PUPPET },
      ],
    });
  });

  it('references nobody for groups it does not know or rooms without people', () => {
    assert.deepEqual(slackToXmpp('<!subteam^S9|@ops> <!here>', { ...WITH_ROOM, everyone: [] }), {
      body: '@ops @here',
      mentions: [],
    });
  });

  it('references nobody from inside code', () => {
    assert.deepEqual(slackToXmpp('`<!here>` ```<!subteam^S1|@eng>```', WITH_ROOM), {
      body: '`@here`\n```\n@eng\n```',
      mentions: [],
    });
  });

  it('formats dates in the configured time zone', () => {
    assert.equal(
      slackToXmpp('due <!date^1392734382^{date_short_pretty} at {time}|Feb 18, 2014 PST>', WITH_ROOM).body,
      'due Feb 18, 2014 at 10:39 PM',
    );
    assert.equal(
      slackToXmpp('<!date^1392734382^{date_num}^https://a.b/x|fallback>', WITH_ROOM).body,
      '2014-02-18 (https://a.b/x)',
    );
  });

  it('shows the fallback text for dates it cannot format', () => {
    assert.equal(slackToXmpp('<!date^1392734382^{fortnight}|in a while>', WITH_ROOM).body, 'in a while');
    assert.equal(slackToXmpp('<!date^1392734382^{date}|without a zone>', NAMES).body, 'without a zone');
  });

  it('finds the user groups and broadcasts a message mentions', () => {
    assert.deepEqual(slackMentionIds('<!subteam^S1|@eng> <!subteam^S1>'), {
      users: [],
      channels: [],
      groups: ['S1'],
      broadcast: false,
    });
    assert.equal(slackMentionIds('<!channel>').broadcast, true);
    assert.equal(slackMentionIds('<!date^1^{date}|x>').broadcast, false);
  });
});

describe('broadcasts and user groups from XMPP', () => {
  const USERS = { byNick: new Map([['Zach', 'U1']]), byJid: new Map<string, string>() };
  const TARGETS = {
    broadcasts: true,
    groups: new Map([
      ['eng', 'S1'],
      ['eng-leads', 'S2'],
    ]),
  };

  it('turns @here, @channel and @everyone into Slack broadcasts', () => {
    assert.equal(
      xmppToSlack('@here, @Channel and @everyone.', [], USERS, TARGETS),
      '<!here>, <!channel> and <!everyone>.',
    );
  });

  it('keeps broadcasts as plain text when the channel turned them off', () => {
    assert.equal(xmppToSlack('@here @eng', [], USERS, { ...TARGETS, broadcasts: false }), '@here <!subteam^S1>');
  });

  it('turns @handle into a user group mention, preferring the longest handle', () => {
    assert.equal(
      xmppToSlack('@eng-leads and @ENG: see @eng-x', [], USERS, TARGETS),
      '<!subteam^S2> and <!subteam^S1>: see @eng-x',
    );
  });

  it('leaves words that only contain a broadcast or handle alone', () => {
    assert.equal(
      xmppToSlack('mail me@here or @hereabouts or @engineering', [], USERS, TARGETS),
      'mail me@here or @hereabouts or @engineering',
    );
  });

  it('does not broadcast from inside code', () => {
    assert.equal(xmppToSlack('`@here`\n```\n@eng\n```', [], USERS, TARGETS), '`@here`\n```\n@eng\n```');
  });

  it('keeps Slack people mentions alongside broadcasts', () => {
    assert.equal(xmppToSlack('Zach: @here 🎉 @eng', [], USERS, TARGETS), '<@U1>: <!here> 🎉 <!subteam^S1>');
  });
});
