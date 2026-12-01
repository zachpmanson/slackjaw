import assert from 'node:assert';
import { describe, it } from 'node:test';
import { formatSlackDate, isTimeZone } from '../../bridge/slack-dates.js';

const POSTED = '1392734382';
const at = (iso: string) => () => new Date(iso);
const LOS_ANGELES = { timeZone: 'America/Los_Angeles', now: at('2020-01-01T00:00:00Z') };

describe('formatSlackDate', () => {
  it('formats each date and time token in the configured time zone', () => {
    const format = (tokens: string) => formatSlackDate(POSTED, tokens, LOS_ANGELES);
    assert.equal(format('{date_num}'), '2014-02-18');
    assert.equal(format('{date}'), 'February 18th, 2014');
    assert.equal(format('{date_short}'), 'Feb 18, 2014');
    assert.equal(format('{date_long}'), 'Tuesday, February 18th, 2014');
    assert.equal(format('{time}'), '6:39 AM');
    assert.equal(format('{time_secs}'), '6:39:42 AM');
    assert.equal(format('Posted {date_long_pretty} at {time}'), 'Posted Tuesday, February 18th, 2014 at 6:39 AM');
  });

  it('uses the time zone to pick the day', () => {
    assert.equal(
      formatSlackDate('1392768000', '{date_long} {time}', { ...LOS_ANGELES, timeZone: 'UTC' }),
      'Wednesday, February 19th, 2014 12:00 AM',
    );
    assert.equal(
      formatSlackDate('1392768000', '{date_long} {time}', LOS_ANGELES),
      'Tuesday, February 18th, 2014 4:00 PM',
    );
  });

  it('says yesterday, today or tomorrow in the pretty formats, by the configured day', () => {
    const near = (now: string) => ({ timeZone: 'America/Los_Angeles', now: at(now) });
    assert.equal(formatSlackDate(POSTED, '{date_pretty}', near('2014-02-18T23:00:00Z')), 'today');
    assert.equal(formatSlackDate(POSTED, '{date_short_pretty}', near('2014-02-19T09:00:00Z')), 'yesterday');
    assert.equal(formatSlackDate(POSTED, '{date_long_pretty}', near('2014-02-17T09:00:00Z')), 'tomorrow');
    assert.equal(formatSlackDate(POSTED, '{date_pretty}', near('2014-02-19T07:00:00Z')), 'today');
  });

  it('writes ordinals the English way', () => {
    const day = (iso: string) =>
      formatSlackDate(String(Date.parse(iso) / 1000), '{date}', { ...LOS_ANGELES, timeZone: 'UTC' });
    assert.equal(day('2021-03-01T12:00:00Z'), 'March 1st, 2021');
    assert.equal(day('2021-03-02T12:00:00Z'), 'March 2nd, 2021');
    assert.equal(day('2021-03-03T12:00:00Z'), 'March 3rd, 2021');
    assert.equal(day('2021-03-11T12:00:00Z'), 'March 11th, 2021');
    assert.equal(day('2021-03-12T12:00:00Z'), 'March 12th, 2021');
    assert.equal(day('2021-03-22T12:00:00Z'), 'March 22nd, 2021');
  });

  it('writes noon and midnight as 12', () => {
    const utc = { ...LOS_ANGELES, timeZone: 'UTC' };
    assert.equal(formatSlackDate('1392724800', '{time}', utc), '12:00 PM');
    assert.equal(formatSlackDate('1392681600', '{time}', utc), '12:00 AM');
  });

  it('says how long ago, or how far ahead, the time is', () => {
    const ago = (seconds: number) =>
      formatSlackDate(String(1392734382 - seconds), '{ago}', { timeZone: 'UTC', now: () => new Date(1392734382_000) });
    assert.equal(ago(20), 'just now');
    assert.equal(ago(60), '1 minute ago');
    assert.equal(ago(3 * 3600 + 5), '3 hours ago');
    assert.equal(ago(2 * 86400), '2 days ago');
    assert.equal(ago(400 * 86400), '1 year ago');
    assert.equal(ago(-5 * 60), 'in 5 minutes');
  });

  it('gives up on unknown tokens and bad timestamps', () => {
    assert.equal(formatSlackDate(POSTED, '{date} {fortnight}', LOS_ANGELES), undefined);
    assert.equal(formatSlackDate(POSTED, '{constructor}', LOS_ANGELES), undefined);
    assert.equal(formatSlackDate('soon', '{date}', LOS_ANGELES), undefined);
    assert.equal(formatSlackDate('1e400', '{date}', LOS_ANGELES), undefined);
  });

  it('keeps text around the tokens', () => {
    assert.equal(formatSlackDate(POSTED, 'due {date_num}!', LOS_ANGELES), 'due 2014-02-18!');
  });
});

describe('isTimeZone', () => {
  it('accepts IANA zone names and rejects anything else', () => {
    assert.equal(isTimeZone('Australia/Perth'), true);
    assert.equal(isTimeZone('UTC'), true);
    assert.equal(isTimeZone('Mars/Olympus'), false);
  });
});
