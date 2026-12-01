import assert from 'node:assert';
import { describe, it } from 'node:test';
import { visibilityAfterConversion, visibilityConfiguration } from '../../bridge/visibility.js';

describe('room visibility', () => {
  it('lists and opens the rooms of public channels, and hides and closes those of private ones', () => {
    assert.deepEqual(visibilityConfiguration(false), {
      'muc#roomconfig_publicroom': '1',
      'muc#roomconfig_membersonly': '0',
      mam: '1',
    });
    assert.deepEqual(visibilityConfiguration(true), {
      'muc#roomconfig_publicroom': '0',
      'muc#roomconfig_membersonly': '1',
      mam: '1',
    });
  });

  it('reads conversions from the message Slack posts in the channel', () => {
    assert.equal(visibilityAfterConversion('channel_convert_to_private'), true);
    assert.equal(visibilityAfterConversion('channel_convert_to_public'), false);
    assert.equal(visibilityAfterConversion('channel_join'), undefined);
    assert.equal(visibilityAfterConversion(undefined), undefined);
  });
});
