import { generateSigningKey, signPayload } from '@focusguard/policy-schema';
import { TEST_BREAK, TEST_DEVICE_ID, TEST_SESSION_ID, TEST_USER_ID, buildTestPolicy } from '@focusguard/test-fixtures';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeChrome } from '../test-support/fake-chrome';

/**
 * Planned breaks in the service worker (ADR-0015), against a fake `chrome`.
 * The timeline is the fixture policy: a 60 minute session from 09:00 with one
 * break from 09:25 to 09:35 and an instagram.com manual block.
 */

const key = generateSigningKey();
const at = (hhmm: string) => new Date(`2026-03-01T${hhmm}:00.000Z`);

type Fake = ReturnType<typeof makeChrome>;

let fake: Fake;
let applyBreakState: typeof import('./breaks').applyBreakState;
let installRules: typeof import('./rules').installRules;
let restoreEnforcement: typeof import('./session-store').restoreEnforcement;

function storeSession(policyOverrides = {}) {
  const policy = buildTestPolicy({ breaks: [TEST_BREAK], keyId: key.keyId, ...policyOverrides });
  const envelope = signPayload(policy, key);
  fake.storage.set('activeSession', {
    sessionId: TEST_SESSION_ID,
    userId: TEST_USER_ID,
    deviceId: TEST_DEVICE_ID,
    strictness: 'strict',
    goalTitle: 'Learn Python',
    goalDescription: 'Learn Python',
    startAt: policy.startAt,
    scheduledEndAt: policy.endAt,
    policy,
    signature: envelope.signature,
    keyId: key.keyId,
    installedAt: policy.startAt,
  });
  return policy;
}

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.stubGlobal('__POLICY_PUBLIC_KEYS__', { [key.keyId]: key.publicKeyHex });
  fake = makeChrome();
  vi.stubGlobal('chrome', fake.api);
  ({ applyBreakState } = await import('./breaks'));
  ({ installRules } = await import('./rules'));
  ({ restoreEnforcement } = await import('./session-store'));
});

afterAll(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

beforeEach(() => {
  fake.storage.clear();
  fake.rules.length = 0;
  fake.alarms.clear();
  fake.notifications.length = 0;
  fake.badge.text = '';
  fake.resetTabs();
});

describe('applyBreakState', () => {
  it('before the break: keeps blocking, shows minutes left, and arms the alarm for the break', async () => {
    vi.setSystemTime(at('09:10'));
    const policy = storeSession();
    await installRules(policy);
    await applyBreakState();

    expect(fake.rules).toHaveLength(1);
    expect(fake.badge.text).toBe('50m');
    expect(fake.notifications).toEqual([]);
    expect(fake.alarms.get('focusguard-break')?.when).toBe(at('09:25').getTime());
  });

  it('when the break begins: switches blocking off, says so once, and arms the alarm for its end', async () => {
    vi.setSystemTime(at('09:10'));
    await installRules(storeSession());
    vi.setSystemTime(at('09:25'));
    await applyBreakState();

    expect(fake.rules).toHaveLength(0);
    expect(fake.badge.text).toBe('rest');
    expect(fake.notifications).toHaveLength(1);
    expect(fake.notifications[0]!.title).toBe('Break time');
    expect(fake.alarms.get('focusguard-break')?.when).toBe(at('09:35').getTime());

    // The same boundary seen again (popup open, maintenance tick) is not announced twice.
    vi.setSystemTime(at('09:27'));
    await applyBreakState();
    expect(fake.notifications).toHaveLength(1);
    expect(fake.rules).toHaveLength(0);
  });

  it('the minute-by-minute restore does not switch blocking back on mid-break', async () => {
    vi.setSystemTime(at('09:10'));
    await installRules(storeSession());
    vi.setSystemTime(at('09:25'));
    await applyBreakState();

    vi.setSystemTime(at('09:30'));
    const restored = await restoreEnforcement();
    expect(restored.degraded).toBeUndefined();
    expect(restored.rulesInstalled).toBe(0);
    expect(fake.rules).toHaveLength(0);
  });

  it('when the break ends: switches blocking back on, says so, and leaves no alarm behind', async () => {
    vi.setSystemTime(at('09:10'));
    await installRules(storeSession());
    vi.setSystemTime(at('09:25'));
    await applyBreakState();
    // A manually restricted page opened during the break.
    const restrictedTab = fake.addTab({ url: 'https://instagram.com/feed', status: 'complete' });
    vi.setSystemTime(at('09:35'));
    await applyBreakState();

    expect(fake.rules).toHaveLength(1);
    expect(fake.badge.text).toBe('25m');
    expect(fake.notifications.map((n) => n.title)).toEqual(['Break time', 'Break over']);
    expect(fake.notifications[1]!.message).toContain('Learn Python');
    expect(fake.alarms.has('focusguard-break')).toBe(false);
    expect(fake.tabUpdates).toContainEqual({
      tabId: restrictedTab,
      props: { url: 'chrome-extension://test/block/block.html?reason=manual_block' },
    });
  });

  it('adopted mid-break (a new browser start): blocking is already off and the user is told', async () => {
    vi.setSystemTime(at('09:30'));
    storeSession();
    await applyBreakState();
    expect(fake.rules).toHaveLength(0);
    expect(fake.badge.text).toBe('rest');
    expect(fake.notifications).toHaveLength(1);
  });

  it('a tampered policy is not enforced: restore rejects an edited break window', async () => {
    vi.setSystemTime(at('09:10'));
    const policy = storeSession();
    const stored = fake.storage.get('activeSession') as { policy: typeof policy };
    // Stretch the break to cover the rest of the session without re-signing.
    stored.policy = { ...policy, breaks: [{ ...TEST_BREAK, endAt: '2026-03-01T09:59:00.000Z' }] };
    const restored = await restoreEnforcement();
    expect(restored.degraded).toBe('bad_signature');
    expect(fake.rules).toHaveLength(0);
  });

  it('with no session: clears the badge and the alarm', async () => {
    fake.badge.text = '12m';
    fake.alarms.set('focusguard-break', { when: 1 });
    await applyBreakState();
    expect(fake.badge.text).toBe('');
    expect(fake.alarms.has('focusguard-break')).toBe(false);
  });

  it('a session without breaks never schedules a break alarm', async () => {
    vi.setSystemTime(at('09:10'));
    storeSession({ breaks: undefined });
    await applyBreakState();
    expect(fake.alarms.has('focusguard-break')).toBe(false);
    expect(fake.badge.text).toBe('50m');
  });
});
