import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { protectionStatusLabel, restrictionLabel } from './labels.ts';

describe('protectionStatusLabel', () => {
  it('never claims Protected without a device or a verified ok status', () => {
    assert.equal(protectionStatusLabel(undefined, false).text, 'No device');
    assert.equal(protectionStatusLabel('ok', false).text, 'No device');
    assert.equal(protectionStatusLabel('unknown', true).text, 'Not verified');
    assert.notEqual(protectionStatusLabel('unknown', true).text, 'Protected');
  });

  it('reports verified and degraded states honestly', () => {
    assert.deepEqual(
      { text: protectionStatusLabel('ok', true).text, tone: protectionStatusLabel('ok', true).tone },
      { text: 'Protected', tone: 'ok' },
    );
    assert.equal(protectionStatusLabel('degraded', true).text, 'Partly protected');
    assert.equal(protectionStatusLabel('degraded', true).tone, 'warn');
    assert.equal(protectionStatusLabel('permissions_revoked', true).text, 'Not protected');
    assert.equal(protectionStatusLabel('permissions_revoked', true).tone, 'danger');
    assert.equal(protectionStatusLabel('offline', true).text, 'Offline');
  });
});

describe('restrictionLabel', () => {
  it('maps category ids to their shared display labels', () => {
    assert.equal(restrictionLabel('category', 'games', 'games'), 'Games');
    assert.equal(restrictionLabel('category', 'social_media', 'Social media'), 'Social media');
  });

  it('keeps domain labels and passes through unknown categories', () => {
    assert.equal(restrictionLabel('domain', 'blocked.example', 'blocked.example'), 'blocked.example');
    assert.equal(restrictionLabel('category', 'custom', 'Custom'), 'Custom');
  });
});
