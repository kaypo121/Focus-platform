import { describe, expect, it } from 'vitest';
import { badgeText, breakLine, finishLine, protectionLabel, sessionProgress, shouldAsk, timeLeftLabel } from './focus-view';

describe('sessionProgress', () => {
  const start = '2026-12-19T10:00:00.000Z';
  const end = '2026-12-19T11:00:00.000Z';

  it('is the elapsed share of the committed time', () => {
    expect(sessionProgress(start, end, 3600)).toBe(0);
    expect(sessionProgress(start, end, 900)).toBe(0.75);
    expect(sessionProgress(start, end, 0)).toBe(1);
  });

  it('stays inside 0..1 for bad input', () => {
    expect(sessionProgress(start, end, 9999)).toBe(0);
    expect(sessionProgress(null, end, 100)).toBe(0);
    expect(sessionProgress(end, start, 100)).toBe(0);
  });
});

describe('timeLeftLabel', () => {
  it('rounds up to whole minutes and never shows seconds', () => {
    expect(timeLeftLabel(3900)).toBe('1 h 5 min');
    expect(timeLeftLabel(3600)).toBe('1 h');
    expect(timeLeftLabel(1861)).toBe('32 min');
    expect(timeLeftLabel(60)).toBe('1 min');
    expect(timeLeftLabel(59)).toBe('Under a minute');
    expect(timeLeftLabel(0)).toBe('Finishing');
  });
});

describe('protectionLabel', () => {
  it('never claims protection that is absent', () => {
    expect(protectionLabel('ok', true).text).toBe('Protected');
    expect(protectionLabel('degraded', true).text).toBe('Partly protected');
    expect(protectionLabel('permissions_revoked', true).text).toBe('Not protected');
    expect(protectionLabel('unknown', true).text).toBe('Checking');
    // No session means nothing is enforced, so "Protected" would be a false claim.
    expect(protectionLabel('ok', false).text).toBe('Ready');
    expect(protectionLabel('degraded', false).text).toBe('Partly protected');
  });
});

describe('protectionLabel on a planned break', () => {
  it('says so instead of claiming protection', () => {
    expect(protectionLabel('ok', true, true)).toEqual({ text: 'On a break', tone: 'ok' });
    // A revoked permission is still reported, break or not.
    expect(protectionLabel('permissions_revoked', true, true).text).toBe('Not protected');
    // Without a session there is no break to be on.
    expect(protectionLabel('ok', false, true).text).toBe('Ready');
  });
});

describe('badgeText', () => {
  it('shows minutes left, hours past 99 minutes, and rest on a break', () => {
    expect(badgeText(22 * 60, false)).toBe('22m');
    expect(badgeText(61, false)).toBe('2m');
    expect(badgeText(99 * 60, false)).toBe('99m');
    expect(badgeText(100 * 60, false)).toBe('2h');
    expect(badgeText(240 * 60, false)).toBe('4h');
    expect(badgeText(10 * 60, true)).toBe('rest');
  });

  it('is empty when no time is left', () => {
    expect(badgeText(0, false)).toBe('');
    expect(badgeText(-5, false)).toBe('');
  });

  it('never exceeds four characters', () => {
    for (let minutes = 1; minutes <= 480; minutes++) expect(badgeText(minutes * 60, false).length).toBeLessThanOrEqual(4);
  });
});

describe('breakLine', () => {
  const clock = (iso: string) => iso.slice(11, 16);
  it('describes where the user is in the plan', () => {
    expect(breakLine('2026-03-01T09:35:00.000Z', null, clock)).toBe('On a break until 09:35. Your sites are open.');
    expect(breakLine(null, '2026-03-01T09:55:00.000Z', clock)).toBe('Next break at 09:55.');
    expect(breakLine(null, null, clock)).toBe('');
  });
});

describe('shouldAsk', () => {
  it('asks once per site in a session', () => {
    expect(shouldAsk({ sessionId: 's1', domains: [] }, 's1', 'example.com')).toBe(true);
    expect(shouldAsk({ sessionId: 's1', domains: ['example.com'] }, 's1', 'example.com')).toBe(false);
    // A new session starts with a clean slate.
    expect(shouldAsk({ sessionId: 's1', domains: ['example.com'] }, 's2', 'example.com')).toBe(true);
    expect(shouldAsk({ sessionId: 's1', domains: [] }, 's1', '')).toBe(false);
  });
});

describe('finishLine', () => {
  it('states the time given, without judging an early stop', () => {
    expect(finishLine({ goalTitle: 'Learn Python', minutes: 50, plannedMinutes: 50, early: false })).toBe(
      '50 minutes on Learn Python.',
    );
    expect(finishLine({ goalTitle: 'Learn Python', minutes: 1, plannedMinutes: 50, early: true })).toBe(
      '1 minute of a planned 50 on Learn Python.',
    );
  });
});
