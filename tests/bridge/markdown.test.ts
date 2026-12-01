import assert from 'node:assert';
import { describe, it } from 'node:test';
import { CODE, EMPHASIS, STRIKE, STRONG } from '../../bridge/formatting.js';
import { scanMarkdownInline } from '../../bridge/markdown.js';
import { type SlackNames, slackToXmpp, xmppToSlack } from '../../bridge/mentions.js';
import { withoutRanges } from '../../bridge/threads.js';

const ZACH = { nick: 'Zach', jid: 'zach@user.slack.example.org' };
const ALICE = { nick: 'Al_ice', jid: 'alice@user.slack.example.org' };
const NAMES: SlackNames = {
  users: new Map([
    ['U1', ZACH],
    ['U2', ALICE],
  ]),
  channels: new Map([['C1', 'general']]),
  format: 'markdown',
};
const USERS = {
  byNick: new Map([
    ['Zach', 'U1'],
    ['Al_ice', 'U2'],
  ]),
  byJid: new Map([
    ['zach@user.slack.example.org', 'U1'],
    ['alice@user.slack.example.org', 'U2'],
  ]),
};
const NO_TARGETS = { broadcasts: false, groups: new Map<string, string>() };

const toXmpp = (text: string) => slackToXmpp(text, NAMES);
const body = (text: string) => toXmpp(text).body;
const toSlack = (text: string, mentions: { begin: number; end: number; jid: string }[] = []) =>
  xmppToSlack(text, mentions, USERS, NO_TARGETS, 'markdown');

const styled = (text: string) => {
  const chars = Array.from(text);
  const inline = scanMarkdownInline(chars);
  return chars
    .map((char, index) => (inline.hidden[index] ? '' : `${char}${inline.styles[index] || ''}`))
    .join(' ')
    .replace(/ +/g, ' ')
    .trim();
};

describe('scanMarkdownInline', () => {
  it('reads strong, emphasis, strikethrough and code', () => {
    assert.equal(
      styled('**a** __b__ *c* _d_ ~~e~~ ~f~ `g`'),
      `a${STRONG} b${STRONG} c${EMPHASIS} d${EMPHASIS} e${STRIKE} f${STRIKE} g${CODE}`,
    );
  });

  it('follows CommonMark flanking: * works inside words, _ does not', () => {
    assert.equal(styled('a*b*c'), `a b${EMPHASIS} c`);
    assert.equal(styled('snake_case_name'), 's n a k e _ c a s e _ n a m e');
    assert.equal(styled('a * b * c'), 'a * b * c');
  });

  it('nests and shares delimiter runs', () => {
    assert.equal(styled('***a***'), `a${STRONG | EMPHASIS}`);
    assert.equal(styled('**a *b* c**'), `a${STRONG} ${STRONG} b${STRONG | EMPHASIS} ${STRONG} c${STRONG}`);
    assert.equal(styled('*a **b***'), `a${EMPHASIS} ${EMPHASIS} b${STRONG | EMPHASIS}`);
  });

  it('applies the rule of three to runs that can both open and close', () => {
    assert.equal(
      styled('*foo**bar**baz*'),
      `f${EMPHASIS} o${EMPHASIS} o${EMPHASIS} b${3} a${3} r${3} b${EMPHASIS} a${EMPHASIS} z${EMPHASIS}`,
    );
  });

  it('matches code spans by run length and reads nothing inside them', () => {
    assert.equal(styled('``a ` *b*``'), `a${CODE} ${CODE} \`${CODE} ${CODE} *${CODE} b${CODE} *${CODE}`);
    assert.equal(styled('`unclosed *a*'), `\` u n c l o s e d a${EMPHASIS}`);
  });

  it('turns a backslash escape into the literal character', () => {
    assert.equal(styled('\\*a\\* \\\\'), '* a * \\');
  });

  it('leaves bare URLs alone', () => {
    assert.equal(styled('https://x.org/*a*_b_'), 'h t t p s : / / x . o r g / * a * _ b _');
  });

  it('finds inline links, images and autolinks', () => {
    const inline = scanMarkdownInline(Array.from('[a](https://b) ![c](d "t") <https://e> <f@g.org> [no]'));
    assert.deepEqual(
      inline.links.map(({ url }) => url),
      ['https://b', 'd', 'https://e', 'mailto:f@g.org'],
    );
  });
});

describe('Markdown from XMPP to Slack', () => {
  it('converts strong, emphasis, strikethrough and code', () => {
    assert.equal(toSlack('**b** __b__ *i* _i_ ~~s~~ ~s~ `c` ***bi***'), '*b* *b* _i_ _i_ ~s~ ~s~ `c` *_bi_*');
  });

  it('nests styles', () => {
    assert.equal(toSlack('**bold _and italic_ here**'), '*bold _and italic_ here*');
    assert.equal(toSlack('~~gone **and bold**~~'), '~gone *and bold*~');
  });

  it('restyles nothing inside code spans', () => {
    assert.equal(toSlack('`**x** _y_ @Zach <b>`'), '`**x** _y_ @Zach &lt;b&gt;`');
    assert.equal(toSlack('**bold `code *x*` bold**'), '*bold `code *x*` bold*');
  });

  it('converts fenced code blocks with backticks or tildes, dropping the language', () => {
    assert.equal(
      toSlack('```python\n**x** @Zach <b>\n```\n~~~\nplain\n~~~\nafter @Zach'),
      '```\n**x** @Zach &lt;b&gt;\n```\n```\nplain\n```\nafter <@U1>',
    );
  });

  it('closes a fence only with the same character and at least as many', () => {
    assert.equal(toSlack('````\n```\n~~~\n````'), '```\n```\n~~~\n```');
  });

  it('ends an unclosed fence with the message', () => {
    assert.equal(toSlack('```\nunterminated **x**'), '```\nunterminated **x**\n```');
  });

  it('removes the indent of an indented fence from its lines', () => {
    assert.equal(toSlack('1. run\n   ```sh\n   make\n     indented\n   ```'), '1. run\n```\nmake\n  indented\n```');
  });

  it('converts quotes, nested quotes and code in quotes', () => {
    assert.equal(toSlack('> q **b**\n> > nested\n>no space\nout'), '> q *b*\n> &gt; nested\n> no space\nout');
    assert.equal(toSlack('> ```js\n> let a = 1;\n> ```'), '> ```\n> let a = 1;\n> ```');
  });

  it('turns links, images and autolinks into Slack links', () => {
    assert.equal(
      toSlack('[docs](https://x.org/a_(b)) ![chart](https://x.org/c.png) <https://y.org> <me@x.org>'),
      '<https://x.org/a_(b)|docs> <https://x.org/c.png|chart> <https://y.org> <mailto:me@x.org|me@x.org>',
    );
  });

  it('keeps a link styled as a whole, and reads the label as plain text', () => {
    assert.equal(toSlack('**[bold link](https://a)**'), '*<https://a|bold link>*');
    assert.equal(toSlack('[**inner** `c` & <d>](https://b)'), '<https://b|inner c &amp; &lt;d&gt;>');
  });

  it('writes a link whose label is its URL, or that has no label, as the bare URL', () => {
    assert.equal(toSlack('[https://a.org](https://a.org) [](https://b.org)'), '<https://a.org> <https://b.org>');
  });

  it('keeps the label of a link with no destination, and encodes what Slack links cannot hold', () => {
    assert.equal(
      toSlack('[x]() [y](<https://c.org/a b|c>) [t](https://e.org "title")'),
      'x <https://c.org/a%20b%7Cc|y> <https://e.org|t>',
    );
  });

  it('leaves unclosed link syntax as text', () => {
    assert.equal(toSlack('[a] [b](c [d](e'), '[a] [b](c [d](e');
  });

  it('does not turn @nicks in a link label into mentions', () => {
    assert.equal(toSlack('[@Zach doc](https://z.org) @Zach'), '<https://z.org|@Zach doc> <@U1>');
    assert.equal(
      toSlack('[ask @Zach](https://z.org)', [{ begin: 5, end: 10, jid: ZACH.jid }]),
      '<https://z.org|ask @Zach>',
    );
  });

  it('makes a heading a bold line', () => {
    assert.equal(
      toSlack('# Title *x*\n## Sub ##\n###### Six\n####### seven\n#tag'),
      '*Title _x_*\n*Sub*\n*Six*\n####### seven\n#tag',
    );
  });

  it('keeps a heading whose bold Slack cannot show as plain text', () => {
    assert.equal(toSlack('# a*b'), 'a*b');
  });

  it('turns - * + bullets into •, keeping indentation, and keeps numbered items', () => {
    assert.equal(
      toSlack('* item **b**\n- dash\n  + nested *i*\n1. one\n2) two'),
      '• item *b*\n• dash\n  • nested _i_\n1. one\n2) two',
    );
  });

  it('keeps thematic breaks, which a • would change, as text', () => {
    assert.equal(toSlack('* * *\n---\n***'), '* * *\n---\n***');
  });

  it('turns escaped characters into the literal character', () => {
    assert.equal(toSlack('2 \\* 3 \\_x\\_ \\# \\[a\\](b)'), '2 * 3 _x_ # [a](b)');
  });

  it('keeps unbalanced markers as text', () => {
    assert.equal(toSlack('**unbalanced *also ~~x'), '**unbalanced *also ~~x');
    assert.equal(toSlack('**a*'), '*_a_');
  });

  it('puts back the Markdown markers where Slack cannot show the style', () => {
    assert.equal(toSlack('foo**bar**baz 2*3*4'), 'foo**bar**baz 2*3*4');
  });

  it('keeps fixing other spans after an escaped marker Slack reads as styling', () => {
    assert.equal(toSlack('\\*not\\* foo**bar**baz'), '*not* foo**bar**baz');
  });

  it('leaves tables and HTML as text', () => {
    assert.equal(toSlack('| a | **b** |\n|---|---|\n<div>x</div>'), '| a | *b* |\n|---|---|\n&lt;div&gt;x&lt;/div&gt;');
  });

  it('keeps bare URLs as they are, even with markers in them', () => {
    assert.equal(toSlack('https://x.org/*a*_b_ **https://y.org**'), 'https://x.org/*a*_b_ *https://y.org*');
  });

  it('escapes Slack control characters outside mentions and links', () => {
    assert.equal(toSlack('a & <b> **c & d**'), 'a &amp; &lt;b&gt; *c &amp; d*');
  });

  it('turns styled @nicks and references into mentions, but not inside code', () => {
    assert.equal(toSlack('**@Zach** ~~@Al_ice~~ `@Zach`'), '*<@U1>* ~<@U2>~ `@Zach`');
  });

  it('keeps reference offsets right after emoji, astral characters and removed markers', () => {
    const text = '😀 **𝒳** `x` [l](u) hey you';
    const begin = Array.from(text).indexOf('h');
    assert.equal(toSlack(text, [{ begin, end: begin + 3, jid: ZACH.jid }]), '😀 *𝒳* `x` <u|l> <@U1> you');
  });

  it('ignores a reference that covers removed markers', () => {
    assert.equal(toSlack('**Zach**', [{ begin: 0, end: 8, jid: ZACH.jid }]), '*Zach*');
  });

  it('strips a reply fallback before reading Markdown, keeping later references', () => {
    const quote = '> Al_ice: **root** 😀\n';
    const message = `${quote}**sure** @Zach`;
    const begin = Array.from(message).indexOf('@');
    const stripped = withoutRanges(
      message,
      [{ begin, end: begin + 5, jid: ZACH.jid }],
      [{ start: 0, end: Array.from(quote).length }],
    );
    assert.equal(toSlack(stripped.body, stripped.mentions), '*sure* <@U1>');
  });

  it('keeps addressed nicks and broadcasts', () => {
    assert.equal(
      xmppToSlack('Zach: **@here** look', [], USERS, { broadcasts: true, groups: new Map() }, 'markdown'),
      '<@U1>: *<!here>* look',
    );
  });
});

describe('Markdown from Slack to XMPP', () => {
  it('renders Slack styles as Markdown', () => {
    assert.equal(body('*b* _i_ ~s~ `c` *_bi_* x'), '**b** *i* ~~s~~ `c` ***bi*** x');
  });

  it('nests styles', () => {
    assert.equal(body('*a _b_ c* _x *y* z_'), '**a *b* c** *x **y** z*');
    assert.equal(body('`a` *`b`*'), '`a` **`b`**');
  });

  it('leaves literal text unescaped', () => {
    assert.equal(
      body('2*3*4 snake_case * item\n# not a heading [x](y)'),
      '2*3*4 snake_case * item\n# not a heading [x](y)',
    );
  });

  it('puts back the Slack markers where Markdown cannot show the style', () => {
    assert.equal(body('\\*b*'), '\\*b*');
  });

  it('renders code blocks as fences, restyling nothing inside', () => {
    assert.equal(body('```let a = `x`; *b* <@U1>```'), '```\nlet a = `x`; *b* @Zach\n```');
  });

  it('quotes with >', () => {
    assert.equal(body('> *q*\nplain\n>>> all\nof *this*'), '> **q**\nplain\n> all\n> of **this**');
  });

  it('turns labelled links into Markdown links and keeps bare links as they are', () => {
    assert.equal(
      body('<https://x.org|docs> <https://y.org> <https://w.org/a_(b)|wiki>'),
      '[docs](https://x.org) https://y.org [wiki](https://w.org/a_(b))',
    );
  });

  it('keeps label (URL) where a Markdown link would break or inside code', () => {
    assert.equal(
      body('<https://w.org/a(b|lab[el]> `<https://x.org|docs>`'),
      'lab[el] (https://w.org/a(b) `docs (https://x.org)`',
    );
  });

  it('keeps mentions as @Nick with references at the right offsets after emoji and markers', () => {
    assert.deepEqual(toXmpp(':tada: *<@U1>* _hi_ <@U2> `<@U1>`'), {
      body: '🎉 **@Zach** *hi* @Al_ice `@Zach`',
      mentions: [
        { begin: 4, end: 9, jid: ZACH.jid },
        { begin: 17, end: 24, jid: ALICE.jid },
      ],
    });
  });

  it('counts fences and markers before later mentions', () => {
    const { body: text, mentions } = toXmpp('*b* ```<@U2>``` 😀 <@U1>');
    assert.equal(text, '**b**\n```\n@Al_ice\n```\n😀 @Zach');
    assert.deepEqual(mentions, [{ begin: 24, end: 29, jid: ZACH.jid }]);
  });

  it('renders emoji outside code only', () => {
    assert.equal(body(':tada: `:tada:` _:wave:_'), '🎉 `:tada:` *👋*');
  });

  it('keeps broadcasts, channels and dates as in styling', () => {
    assert.equal(
      slackToXmpp('<!here> <#C1> <!date^1700000000^{date_short}|fallback>', {
        ...NAMES,
        everyone: [ZACH.jid],
        dates: { timeZone: 'UTC', now: () => new Date('2023-11-14T00:00:00Z') },
      }).body,
      slackToXmpp('<!here> <#C1> <!date^1700000000^{date_short}|fallback>', {
        ...NAMES,
        format: 'styling',
        everyone: [ZACH.jid],
        dates: { timeZone: 'UTC', now: () => new Date('2023-11-14T00:00:00Z') },
      }).body,
    );
  });
});

describe('styling mode', () => {
  it('stays the default in both directions', () => {
    assert.equal(
      slackToXmpp('*b* <https://x.org|docs>', { ...NAMES, format: undefined }).body,
      '*b* docs (https://x.org)',
    );
    assert.equal(xmppToSlack('**b** # h', [], USERS), '**b** # h');
  });
});
