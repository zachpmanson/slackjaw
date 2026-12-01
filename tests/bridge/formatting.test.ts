import assert from 'node:assert';
import { describe, it } from 'node:test';
import { slackEmoji } from '../../bridge/emoji.js';
import { CODE, EMPHASIS, parseSlackSpans, parseXmppSpans, STRIKE, STRONG } from '../../bridge/formatting.js';
import { slackToXmpp, xmppToSlack } from '../../bridge/mentions.js';

const WJ = '⁠';
const ZACH = { nick: 'Zach', jid: 'zach@user.slack.example.org' };
const ALICE = { nick: 'Al_ice', jid: 'alice@user.slack.example.org' };
const NAMES = {
  users: new Map([
    ['U1', ZACH],
    ['U2', ALICE],
  ]),
  channels: new Map([['C1', 'general']]),
};
const USERS = {
  byNick: new Map([
    ['Zach', 'U1'],
    ['Al_ice', 'U2'],
  ]),
  byJid: new Map([['zach@user.slack.example.org', 'U1']]),
};

const body = (text: string) => slackToXmpp(text, NAMES).body;
const toSlack = (text: string) => xmppToSlack(text, [], USERS);
const styled = (parse: typeof parseXmppSpans, text: string) => {
  const chars = Array.from(text);
  const parsed = parse(chars);
  return chars
    .map((char, index) => (parsed.directives[index] ? '' : `${char}${parsed.styles[index] || ''}`))
    .join(' ')
    .replace(/ +/g, ' ')
    .trim();
};

describe('parseXmppSpans', () => {
  it('styles spans that open after whitespace or at the start and close after a non-space', () => {
    assert.equal(styled(parseXmppSpans, '*a* _b_ ~c~ `d`'), `a${STRONG} b${EMPHASIS} c${STRIKE} d${CODE}`);
  });

  it('does not open a span after a letter or punctuation, or before whitespace', () => {
    assert.equal(styled(parseXmppSpans, 'a*b* (*c*) * d*'), 'a * b * ( * c * ) * d *');
  });

  it('matches lazily, so text may follow a closing directive', () => {
    assert.equal(
      styled(parseXmppSpans, '*strong*plain*'),
      `s${STRONG} t${STRONG} r${STRONG} o${STRONG} n${STRONG} g${STRONG} p l a i n *`,
    );
  });

  it('opens a span right after a different opening directive, but not the same one', () => {
    assert.equal(styled(parseXmppSpans, '*_a_*'), `a${STRONG | EMPHASIS}`);
    assert.equal(styled(parseXmppSpans, '**a**'), `*${STRONG} a${STRONG} *`);
  });

  it('needs text between the directives', () => {
    assert.equal(styled(parseXmppSpans, '** __'), '* * _ _');
  });

  it('does not style inside a preformatted span', () => {
    assert.equal(styled(parseXmppSpans, '`*a*`'), `*${CODE} a${CODE} *${CODE}`);
  });
});

describe('parseSlackSpans', () => {
  it('styles spans after punctuation, but only when the closer ends a word', () => {
    assert.equal(styled(parseSlackSpans, '(*a*) *b*c'), `( a${STRONG} ) * b * c`);
  });

  it('never puts the marker inside its own span', () => {
    assert.equal(styled(parseSlackSpans, '*2*3 = 6*'), '* 2 * 3 = 6 *');
  });

  it('reads code before other styles', () => {
    assert.equal(styled(parseSlackSpans, '*a `b* c`'), `* a b${CODE} *${CODE} ${CODE} c${CODE}`);
  });
});

describe('Slack to XMPP formatting', () => {
  it('keeps bold, italics, strikethrough and code that both sides style the same way', () => {
    assert.equal(body('*bold* _it_ ~gone~ `code` *_both_*'), '*bold* _it_ ~gone~ `code` *_both_*');
    assert.equal(body('_a *b* c_'), '_a *b* c_');
  });

  it('stops text Slack shows plainly from becoming styled in XMPP', () => {
    assert.equal(body('_snake_case_ x'), `${WJ}_snake_case_ x`);
    assert.equal(body('use *args and **kwargs'), `use ${WJ}*args and **kwargs`);
    assert.equal(body('*2*3 = 6*'), `${WJ}*2*3 = 6*`);
  });

  it('leaves unbalanced and space-padded markers alone', () => {
    assert.equal(body('* not bold* x ** y *bold * ~a'), '* not bold* x ** y *bold * ~a');
  });

  it('shows the markers of a span XMPP cannot start after punctuation', () => {
    assert.equal(body('(*bold*) (`code`)'), '(*bold*) (`code`)');
  });

  it('moves a code block written on one line onto lines of its own', () => {
    assert.equal(body('run ```make *all*``` now'), 'run\n```\nmake *all*\n```\nnow');
    assert.equal(body('```\nline 1\nline 2\n```\nafter'), '```\nline 1\nline 2\n```\nafter');
  });

  it('keeps a line that starts with an unclosed fence from opening an XMPP code block', () => {
    assert.equal(body('```not code'), `${WJ}\`\`\`not code`);
  });

  it('writes quotes as XMPP quotes, without nesting what Slack does not nest', () => {
    assert.equal(body('&gt; quoted *b*\n&gt; &gt; not nested\nplain'), `> quoted *b*\n> ${WJ}> not nested\nplain`);
    assert.equal(body('&gt;&gt;&gt; all of\nthe rest'), '> all of\n> the rest');
    assert.equal(body('&gt; ```code```'), '> ```\n> code\n> ```');
  });

  it('turns emoji codes into emoji, outside code only, and keeps unknown ones', () => {
    assert.equal(body(':tada: :+1: :custom_thing: `:tada:`'), '🎉 👍 :custom_thing: `:tada:`');
    assert.equal(body('```:tada:```'), '```\n:tada:\n```');
  });

  it('does not mention anyone inside code', () => {
    assert.deepEqual(slackToXmpp('`<@U1>` ```<@U1>``` <@U1>', NAMES), {
      body: '`@Zach`\n```\n@Zach\n```\n@Zach',
      mentions: [{ begin: 22, end: 27, jid: ZACH.jid }],
    });
  });

  it('keeps mention references on the right characters after emoji and inserted joiners', () => {
    assert.deepEqual(slackToXmpp(':tada: 🎉 *b* <@U1>', NAMES), {
      body: '🎉 🎉 *b* @Zach',
      mentions: [{ begin: 8, end: 13, jid: ZACH.jid }],
    });
    assert.deepEqual(slackToXmpp('*args <@U1> x*y', NAMES), {
      body: `${WJ}*args @Zach x*y`,
      mentions: [{ begin: 7, end: 12, jid: ZACH.jid }],
    });
    assert.deepEqual(slackToXmpp('&gt; *hi <@U1>* <@U2>', NAMES), {
      body: '> *hi @Zach* @Al_ice',
      mentions: [
        { begin: 6, end: 11, jid: ZACH.jid },
        { begin: 13, end: 20, jid: ALICE.jid },
      ],
    });
  });

  it('keeps link labels unstyled, as Slack shows them', () => {
    assert.equal(body('<@U2> _x_ <https://a.b/_c_|the *doc*>'), `@Al_ice _x_ the ${WJ}*doc* (https://a.b/_c_)`);
  });
});

describe('XMPP to Slack formatting', () => {
  it('keeps spans that both sides style the same way', () => {
    assert.equal(
      toSlack('*bold* _it_ ~gone~ `code` *_both_* _a *b* c_'),
      '*bold* _it_ ~gone~ `code` *_both_* _a *b* c_',
    );
  });

  it('leaves text XMPP shows plainly unstyled in Slack', () => {
    assert.equal(toSlack('a*b*c _foo_bar https://x.com/*a*'), 'a*b*c _foo_bar https://x.com/*a*');
    assert.equal(toSlack('(*b*)'), '(∗b*)');
  });

  it('shows the markers of a span Slack cannot end before a letter', () => {
    assert.equal(toSlack('*strong*plain'), '*strong*plain');
  });

  it('does not join spans across lines', () => {
    assert.equal(toSlack('*multi\nline*'), '*multi\nline*');
  });

  it('turns preformatted blocks into Slack code blocks, dropping the language hint', () => {
    assert.equal(toSlack('```py\n@Zach *x* <b>\n```\nafter @Zach'), '```\n@Zach *x* &lt;b&gt;\n```\nafter <@U1>');
    assert.equal(toSlack('```\nunterminated'), '```\nunterminated\n```');
  });

  it('keeps triple backticks in plain text from opening a Slack code block', () => {
    assert.equal(toSlack('a ``` b').includes('```'), false);
  });

  it('writes quotes as Slack quotes, showing deeper levels as text', () => {
    assert.equal(toSlack('> q *b*\n>> nested\n>no space\nout'), '> q *b*\n> &gt; nested\n> no space\nout');
    assert.equal(toSlack('> ```\n> code\n> ```'), '> ```\n> code\n> ```');
  });

  it('does not mention anyone inside code', () => {
    assert.equal(toSlack('`@Zach` and @Zach'), '`@Zach` and <@U1>');
    assert.equal(
      xmppToSlack('`hey` hey', [{ begin: 1, end: 4, jid: 'zach@user.slack.example.org' }], USERS),
      '`hey` hey',
    );
  });

  it('mentions inside styled text and after astral characters', () => {
    assert.equal(toSlack('*@Zach* ~@Al_ice~ _@Al_ice_'), '*<@U1>* ~<@U2>~ _@Al_ice_');
    assert.equal(
      xmppToSlack('🎉 *hey* you', [{ begin: 3, end: 6, jid: 'zach@user.slack.example.org' }], USERS),
      '🎉 *<@U1>* you',
    );
  });

  it('escapes Slack control characters in styled text', () => {
    assert.equal(toSlack('a & <b> *c & d*'), 'a &amp; &lt;b&gt; *c &amp; d*');
  });
});

describe('slackEmoji', () => {
  it('finds emoji by their Slack names, with skin tones', () => {
    assert.equal(slackEmoji(':thumbsup:'), '👍');
    assert.equal(slackEmoji(':wave::skin-tone-3:'), '👋🏼');
    assert.equal(slackEmoji(':no_such_emoji:'), undefined);
  });
});
