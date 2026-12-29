import { generateSigningKey, signPayload } from '@focusguard/policy-schema';
import { TEST_BREAK, TEST_DEVICE_ID, TEST_SESSION_ID, TEST_USER_ID, buildTestPolicy } from '@focusguard/test-fixtures';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeChrome } from '../test-support/fake-chrome';

/**
 * Adopting the server's active session on every page load must be cheap: one request however many pages ask at
 * once, and no rewrite of rules or storage when nothing changed.
 */

const key = generateSigningKey();
const NOW = new Date('2026-03-01T09:10:00.000Z');

let fake: ReturnType<typeof makeChrome>;
let adoptServerSession: typeof import('./session-store').adoptServerSession;
let clearActiveSession: typeof import('./session-store').clearActiveSession;
let loadActiveSession: typeof import('./session-store').loadActiveSession;
let reconcileOpenTabs: typeof import('./session-store').reconcileOpenTabs;
let fetchCalls: number;
let serverPolicy: ReturnType<typeof buildTestPolicy>;
let serverSignature: string;

function publish(policyOverrides = {}) {
  serverPolicy = buildTestPolicy({
    keyId: key.keyId,
    breaks: [TEST_BREAK],
    manualRules: [
      { id: crypto.randomUUID(), kind: 'domain', value: 'a.test', domains: ['a.test'], label: 'a.test' },
    ],
    ...policyOverrides,
  });
  serverSignature = signPayload(serverPolicy, key).signature;
}

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  vi.stubGlobal('__POLICY_PUBLIC_KEYS__', { [key.keyId]: key.publicKeyHex });
  fake = makeChrome();
  vi.stubGlobal('chrome', fake.api);
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      fetchCalls++;
      await new Promise((resolve) => setTimeout(resolve, 5));
      const body = {
        session: {
          id: serverPolicy.sessionId,
          goalId: serverPolicy.goal.id,
          goalTitle: serverPolicy.goal.title,
          activityType: null,
          activityTitle: null,
          activityDescription: null,
          deviceId: serverPolicy.deviceId,
          status: 'active',
          strictness: 'strict',
          completionMode: 'fixed_duration',
          maxDurationMinutes: null,
          breakPlan: null,
          durationMinutes: 60,
          startAt: serverPolicy.startAt,
          scheduledEndAt: serverPolicy.endAt,
          actualEndAt: null,
          taskCompletedAt: null,
          completedReason: null,
          createdAt: serverPolicy.startAt,
        },
        policy: serverPolicy,
        signature: serverSignature,
        keyId: key.keyId,
        serverTime: NOW.toISOString(),
      };
      return new Response(JSON.stringify(body), { status: 200 });
    }),
  );
  ({ adoptServerSession, clearActiveSession, loadActiveSession, reconcileOpenTabs } = await import('./session-store'));
});

afterAll(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

beforeEach(() => {
  fake.storage.clear();
  fake.rules.length = 0;
  fake.updates.length = 0;
  fake.resetTabs();
  fetchCalls = 0;
  fake.storage.set('auth', {
    userId: TEST_USER_ID,
    email: 'student@example.com',
    displayName: null,
    accessToken: 'token',
    accessTokenExpiresAt: '2027-01-01T00:00:00.000Z',
    refreshToken: 'refresh',
    refreshTokenExpiresAt: '2027-02-01T00:00:00.000Z',
    deviceId: TEST_DEVICE_ID,
    deviceType: 'chrome_extension',
  });
  publish();
});

describe('adoptServerSession', () => {
  it('commits the server session the first time', async () => {
    expect(await adoptServerSession({ force: true })).toBe(true);
    expect((fake.storage.get('activeSession') as { sessionId: string }).sessionId).toBe(TEST_SESSION_ID);
    expect(fake.rules).toHaveLength(1);
  });

  it('shares one request between pages that ask at the same moment', async () => {
    await Promise.all([1, 2, 3, 4].map(() => adoptServerSession({ force: true })));
    expect(fetchCalls).toBe(1);
  });

  it('leaves rules and storage alone when the same signed policy is already installed', async () => {
    await adoptServerSession({ force: true });
    const stored = fake.storage.get('activeSession');
    fake.updates.length = 0;

    expect(await adoptServerSession({ force: true })).toBe(false);
    expect(fake.updates).toHaveLength(0);
    expect(fake.storage.get('activeSession')).toBe(stored);
  });

  it('still replaces the session when the server has a different policy', async () => {
    await adoptServerSession({ force: true });
    publish({ manualRules: [{ id: crypto.randomUUID(), kind: 'domain', value: 'b.test', domains: ['b.test'], label: 'b.test' }] });

    expect(await adoptServerSession({ force: true })).toBe(true);
    expect(fake.rules).toHaveLength(1);
    expect((fake.storage.get('activeSession') as { signature: string }).signature).toBe(serverSignature);
  });

  it('re-commits when stored metadata was tampered with, restoring it from the signed policy', async () => {
    await adoptServerSession({ force: true });
    const stored = fake.storage.get('activeSession') as Record<string, unknown>;
    fake.storage.set('activeSession', { ...stored, strictness: 'normal', goalTitle: 'Tampered goal' });

    expect(await adoptServerSession({ force: true })).toBe(true);
    const restored = fake.storage.get('activeSession') as { strictness: string; goalTitle: string };
    expect(restored.strictness).toBe('strict');
    expect(restored.goalTitle).toBe('Learn Python');
  });

  it('refuses a stored policy whose signed payload was tampered with', async () => {
    await adoptServerSession({ force: true });
    const stored = fake.storage.get('activeSession') as { policy: Record<string, unknown> };
    fake.storage.set('activeSession', { ...stored, policy: { ...stored.policy, manualRules: [] } });

    expect(await loadActiveSession()).toBeNull();
  });

  it('rejects a replayed older policy version for the same session', async () => {
    publish({ policyVersion: 2 });
    expect(await adoptServerSession({ force: true })).toBe(true);
    const stored = fake.storage.get('activeSession') as { policy: { policyVersion: number } };
    const older = { ...stored.policy, policyVersion: 1 };
    const olderSignature = signPayload(older, key).signature;
    fake.storage.set('activeSession', { ...stored, policy: older, signature: olderSignature });

    expect(await loadActiveSession()).toBeNull();
  });

  it('rejects a malformed active-session response without clearing the current session', async () => {
    await adoptServerSession({ force: true });
    const stored = fake.storage.get('activeSession');
    vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify({}), { status: 200 }));

    expect(await adoptServerSession({ force: true })).toBe(false);
    expect(fake.storage.get('activeSession')).toBe(stored);
    expect(fake.rules).toHaveLength(1);
  });

  it('drops stale self-override grants when a session is committed', async () => {
    fake.storage.set('overrides', {
      'news.example/article': { grantedAt: NOW.toISOString(), sessionId: TEST_SESSION_ID },
    });

    expect(await adoptServerSession({ force: true })).toBe(true);
    expect(fake.storage.has('overrides')).toBe(false);
  });

  it('drops stale self-override grants when the active session is cleared', async () => {
    await adoptServerSession({ force: true });
    fake.storage.set('overrides', { 'news.example/article': { grantedAt: NOW.toISOString() } });

    expect(await loadActiveSession()).not.toBeNull();
    await clearActiveSession();
    expect(fake.storage.has('overrides')).toBe(false);
    expect(fake.storage.has('activeSession')).toBe(false);
  });

  it('does not carry old self-override grants into a new signed policy session', async () => {
    fake.storage.set('overrides', { 'news.example/article': { grantedAt: NOW.toISOString() } });
    expect(await adoptServerSession({ force: true })).toBe(true);
    expect(fake.storage.has('overrides')).toBe(false);

    // Even if something writes the legacy key back mid-session, the next commit removes it.
    fake.storage.set('overrides', { 'news.example/article': { grantedAt: NOW.toISOString() } });
    publish({ policyVersion: 2 });
    expect(await adoptServerSession({ force: true })).toBe(true);
    expect(fake.storage.has('overrides')).toBe(false);
  });

  it('does not clear a local session that belongs to a different device when the server reports none', async () => {
    await adoptServerSession({ force: true });
    const stored = fake.storage.get('activeSession');
    const auth = fake.storage.get('auth') as Record<string, unknown>;
    fake.storage.set('auth', { ...auth, deviceId: '44444444-4444-4444-8444-444444444444' });
    vi.mocked(fetch).mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          session: null,
          policy: null,
          signature: null,
          keyId: null,
          serverTime: NOW.toISOString(),
        }),
        { status: 200 },
      ),
    );

    expect(await adoptServerSession({ force: true })).toBe(false);
    expect(fake.storage.get('activeSession')).toBe(stored);
  });
});

describe('open tab reconciliation and diagnostics', () => {
  it('redirects already-open manually restricted tabs as soon as the policy commits', async () => {
    const restrictedTab = fake.addTab({ url: 'https://a.test/feed', status: 'complete' });
    const otherTab = fake.addTab({ url: 'https://other.test/notes', status: 'complete' });

    expect(await adoptServerSession({ force: true })).toBe(true);

    expect(fake.tabUpdates).toContainEqual({
      tabId: restrictedTab,
      props: { url: 'chrome-extension://test/block/block.html?reason=manual_block' },
    });
    expect(fake.tabMessages.some((m) => m.tabId === otherTab && (m.message as { type?: string }).type === 'recheck')).toBe(true);
    const pending = fake.storage.get('pendingNavigations') as Record<string, { url: string }>;
    expect(pending[String(restrictedTab)]?.url).toBe('https://a.test/feed');

    const diagnostics = fake.storage.get('diagnostics') as {
      activeSessionId: string;
      policyVersion: number;
      installRuleIds?: number[];
      installedRuleIds: number[];
      restrictions: Array<{ value: string }>;
    };
    expect(diagnostics.activeSessionId).toBe(TEST_SESSION_ID);
    expect(diagnostics.policyVersion).toBe(1);
    expect(diagnostics.installedRuleIds).toEqual([1]);
    expect(diagnostics.restrictions.map((r) => r.value)).toEqual(['a.test']);
    // Diagnostics never store the visited page path or content.
    expect(JSON.stringify(diagnostics)).not.toContain('/feed');
  });

  it('reloads a completed tab with no content script once, then respects the guard', async () => {
    const tab = fake.addTab({ url: 'https://other.test/uninspected', status: 'complete', hasContentScript: false });

    expect(await adoptServerSession({ force: true })).toBe(true);
    expect(fake.tabReloads).toEqual([tab]);

    // A second pass should not keep reloading the same URL.
    await reconcileOpenTabs({ reason: 'test_second_pass', reloadMissing: true });
    expect(fake.tabReloads).toEqual([tab]);
  });

  it('manual-only reconciliation redirects restricted tabs without re-classifying unrelated tabs', async () => {
    await adoptServerSession({ force: true });

    const restrictedTab = fake.addTab({ url: 'https://a.test/feed', status: 'complete' });
    const otherTab = fake.addTab({ url: 'https://other.test/notes', status: 'complete' });
    fake.tabMessages.length = 0;
    fake.tabUpdates.length = 0;

    await reconcileOpenTabs({ reason: 'maintenance', manualOnly: true });

    expect(fake.tabUpdates).toContainEqual({
      tabId: restrictedTab,
      props: { url: 'chrome-extension://test/block/block.html?reason=manual_block' },
    });
    expect(fake.tabMessages.some((m) => m.tabId === otherTab)).toBe(false);
  });
});
