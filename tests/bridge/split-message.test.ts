import assert from 'node:assert';
import { describe, it } from 'node:test';
import { SLACK_TEXT_LIMIT, splitSlackText } from '../../bridge/split-message.js';

const fenceCount = (text: string) => text.split('```').length - 1;

const line = (label: string, length: number) => label.padEnd(length, '.');

describe('splitSlackText', () => {
  it('leaves a message within the limit whole', () => {
    assert.deepEqual(splitSlackText('hi', 100), ['hi']);
    assert.deepEqual(splitSlackText('x'.repeat(100), 100), ['x'.repeat(100)]);
  });

  it('splits at the last line break that fits', () => {
    const lines = [line('a', 40), line('b', 40), line('c', 40)];
    assert.deepEqual(splitSlackText(lines.join('\n'), 100), [`${lines[0]}\n${lines[1]}`, lines[2]]);
  });

  it('prefers a paragraph break to a line break', () => {
    const text = `${line('a', 60)}\n\n${line('b', 20)}\n${line('c', 40)}`;
    assert.deepEqual(splitSlackText(text, 100), [line('a', 60), `${line('b', 20)}\n${line('c', 40)}`]);
  });

  it('splits a line longer than the limit at the limit', () => {
    const text = 'x'.repeat(250);
    assert.deepEqual(splitSlackText(text, 100), ['x'.repeat(96), 'x'.repeat(96), 'x'.repeat(58)]);
  });

  it('never splits a mention, a link, an emoji code or an escaped character', () => {
    for (const item of [
      '<@U123ABC>',
      'https://example.org/a/bare/link',
      '<https://example.org/a/long/path|the link>',
      ':thumbsup::skin-tone-3:',
      '&amp;',
    ]) {
      for (let offset = 80; offset < 100; offset += 1) {
        const text = `${'x'.repeat(offset)}${item}${'y'.repeat(150)}`;
        const parts = splitSlackText(text, 100);
        assert.ok(
          parts.some((part) => part.includes(item)),
          `${item} at ${offset} was split: ${JSON.stringify(parts)}`,
        );
        assert.equal(parts.join(''), text);
      }
    }
  });

  it('keeps a part whole when one item is longer than the limit', () => {
    const link = `<https://example.org/${'p'.repeat(150)}>`;
    assert.deepEqual(splitSlackText(link, 100), [link]);
  });

  it('does not split a character made of two UTF-16 units', () => {
    const text = `a${'😀'.repeat(60)}`;
    const parts = splitSlackText(text, 100);
    assert.equal(parts.join(''), text);
    assert.ok(parts.every((part) => !part.includes('�') && part.isWellFormed()));
  });

  it('closes a code block at the end of a part and opens it again in the next', () => {
    const code = Array.from({ length: 6 }, (_, index) => line(`line ${index}`, 30));
    const text = `look:\n\`\`\`\n${code.join('\n')}\n\`\`\`\nafter`;
    const parts = splitSlackText(text, 100);
    assert.deepEqual(parts, [
      `look:\n\`\`\`\n${code[0]}\n${code[1]}\n\`\`\``,
      `\`\`\`\n${code[2]}\n${code[3]}\n${code[4]}\n\`\`\``,
      `\`\`\`\n${code[5]}\n\`\`\`\nafter`,
    ]);
  });

  it('does not open an empty code block when the split falls before its closing fence', () => {
    const code = [line('a', 45), line('b', 45)];
    const text = `\`\`\`\n${code.join('\n')}\n\`\`\`\n${line('after', 50)}`;
    assert.deepEqual(splitSlackText(text, 100), [`\`\`\`\n${code.join('\n')}\n\`\`\``, line('after', 50)]);
  });

  it('closes and reopens code split inside one long line', () => {
    const text = `\`\`\`\n${'z'.repeat(150)}\n\`\`\``;
    const parts = splitSlackText(text, 100);
    assert.deepEqual(parts, [`\`\`\`\n${'z'.repeat(92)}\n\`\`\``, `\`\`\`\n${'z'.repeat(58)}\n\`\`\``]);
  });

  it('drops parts that are only white space', () => {
    assert.deepEqual(splitSlackText(`${line('a', 90)}\n${' '.repeat(20)}`, 100), [line('a', 90)]);
  });

  it('splits 100,000 characters into parts within the limits, in order and complete', () => {
    const lines = Array.from({ length: 2500 }, (_, index) => line(`${index}`, 39));
    const text = `before\n\`\`\`\n${lines.join('\n')}\n\`\`\`\nafter`;
    assert.ok(text.length > 100_000);
    for (const limit of [4_000, SLACK_TEXT_LIMIT]) {
      const parts = splitSlackText(text, limit);
      assert.ok(parts.length >= Math.ceil(text.length / limit));
      assert.ok(parts.every((part) => part.length <= limit && fenceCount(part) % 2 === 0));
      const rejoined = parts
        .map((part, index) => (index > 0 ? part.replace(/^```\n/, '') : part))
        .map((part, index, all) => (index < all.length - 1 ? part.replace(/\n```$/, '') : part))
        .join('\n');
      assert.equal(rejoined, text);
    }
  });
});
