import { generateSigningKey, signPayload } from '@focusguard/policy-schema';
import { TEST_DEVICE_ID, TEST_SESSION_ID, TEST_USER_ID, buildTestPolicy } from '@focusguard/test-fixtures';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeChrome } from '../test-support/fake-chrome';

/**
 * Heartbeat reporting, serialization and session-device acknowledgement.
 * Every request the worker makes is inspected so a stale state snapshot can
 * never be reported after an explicit transition.
 */

const key = generateSigningKey();
const NOW = new Date('2026-03-01T09:10:00.000Z');

type RecordedRequest = { url: string; method: string; body: unknown };

let fake: ReturnType<typeof makeChrome>;
let sendHeartbeat: typeof import('./heartbeat').sendHeartbeat;
let requestHeartbeat: typeof import('./heartbeat').requestHeartbeat;
let readDiagnostics: typeof import('./diagnostics').readDiagnostics;
let requests: RecordedRequest[];

function storeSession(policyOverrides = {}): void {
  const policy = buildTestPolicy({
    keyId: key.keyId,
    manualRules: [
      { id: crypto.randomUUID(), kind: 'domain', value: 'a.test', domains: ['a.test'], label: 'a.test' },
    ],
    ...policyOverrides,
  });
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
}

function storeSnapshot(overrides = {}): void {
  fake.storage.set('enforcementStatus', {
    status: 'ok',
    rulesInstalled: 1,
    policyVerified: true,
    permissionsOk: true,
    activeSessionId: TEST_SESSION_ID,
    updatedAt: new Date().toISOString(),
    ...overrides,
  });
}

function storeAuth(): void {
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
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  vi.stubGlobal('__POLICY_PUBLIC_KEYS__', { [key.keyId]: key.publicKeyHex });
  fake = makeChrome();
  vi.stubGlobal('chrome', fake.api);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = String(input);
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      requests.push({ url, method: init?.method ?? 'GET', body });
      if (url.endsWith('/devices/heartbeat')) {
        return jsonResponse({
          serverTime: new Date().toISOString(),
          clockSkewMs: 0,
          clockRollbackDetected: false,
        });
      }
      return jsonResponse({ ok: true });
    }),
  );
  ({ sendHeartbeat, requestHeartbeat } = await import('./heartbeat'));
  ({ readDiagnostics } = await import('./diagnostics'));
});

afterAll(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

beforeEach(() => {
  fake.storage.clear();
  requests = [];
});

describe('sendHeartbeat', () => {
  it('sends a fresh heartbeat after an in-flight request instead of sharing stale state', async () => {
    storeAuth();
    storeSnapshot({ status: 'degraded', reason: 'rules_not_installed', rulesInstalled: 0 });

    // Hold the first heartbeat open so the second arrives while it is in flight.
    const fetchMock = vi.mocked(fetch);
    const original = fetchMock.getMockImplementation()!;
    let releaseFirst: (() => void) | undefined;
    let markFirstStarted: (() => void) | undefined;
    const firstBlocked = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const firstStarted = new Promise<void>((resolve) => {
      markFirstStarted = resolve;
    });
    fetchMock.mockImplementationOnce(async (input, init) => {
      requests.push({ url: String(input), method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : undefined });
      markFirstStarted?.();
      await firstBlocked;
      return jsonResponse({ serverTime: new Date().toISOString(), clockSkewMs: 0, clockRollbackDetected: false });
    });
    fetchMock.mockImplementation(original);

    const first = sendHeartbeat('session_started');
    // Wait until the first request was built from the degraded snapshot; then
    // change the state while that request is still open.
    await firstStarted;
    storeSnapshot({ status: 'ok', rulesInstalled: 1 });
    const second = sendHeartbeat('manual_request');

    // The second heartbeat must not even start until the first settles.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(requests.filter((r) => r.url.endsWith('/devices/heartbeat'))).toHaveLength(1);
    releaseFirst?.();
    expect(await first).toBe(true);
    expect(await second).toBe(true);

    const heartbeats = requests.filter((r) => r.url.endsWith('/devices/heartbeat'));
    expect(heartbeats).toHaveLength(2);
    expect((heartbeats[0]!.body as { enforcementStatus: string }).enforcementStatus).toBe('degraded');
    expect((heartbeats[1]!.body as { enforcementStatus: string }).enforcementStatus).toBe('ok');
    expect((heartbeats[1]!.body as { rulesInstalled: number }).rulesInstalled).toBe(1);
  });

  it('acknowledges the session device only after a verified heartbeat', async () => {
    storeAuth();
    storeSession();
    storeSnapshot();

    expect(await sendHeartbeat('session_started')).toBe(true);
    const ack = requests.find((r) => r.url.endsWith(`/sessions/${TEST_SESSION_ID}/ack`));
    expect(ack?.body).toMatchObject({
      deviceId: TEST_DEVICE_ID,
      policyVersion: 1,
      enforcementStatus: 'ok',
    });
    const diagnostics = await readDiagnostics();
    expect(diagnostics.heartbeat).toMatchObject({ ok: true, reason: 'session_started' });
  });

  it('does not acknowledge an unverified or mismatched session', async () => {
    storeAuth();
    storeSession();
    storeSnapshot({ policyVerified: false, activeSessionId: null });

    expect(await sendHeartbeat('manual_request')).toBe(true);
    expect(requests.some((r) => r.url.endsWith(`/sessions/${TEST_SESSION_ID}/ack`))).toBe(false);
  });

  it('reports ok for a signed-in extension with no session and updates the stored snapshot', async () => {
    storeAuth();
    fake.storage.set('enforcementStatus', {
      status: 'unknown',
      rulesInstalled: 0,
      policyVerified: false,
      permissionsOk: true,
      activeSessionId: null,
      updatedAt: new Date().toISOString(),
    });

    expect(await sendHeartbeat('sign_in')).toBe(true);
    const heartbeat = requests.find((r) => r.url.endsWith('/devices/heartbeat'));
    expect(heartbeat?.body).toMatchObject({
      enforcementStatus: 'ok',
      activeSessionId: null,
      rulesInstalled: 0,
    });
    const snapshot = fake.storage.get('enforcementStatus') as { status: string; activeSessionId: string | null };
    expect(snapshot.status).toBe('ok');
    expect(snapshot.activeSessionId).toBeNull();
  });

  it('records a failed heartbeat without claiming success or losing local enforcement', async () => {
    storeAuth();
    storeSession();
    storeSnapshot();
    const fetchMock = vi.mocked(fetch);
    const original = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementationOnce(async () => {
      throw new Error('backend offline');
    });
    fetchMock.mockImplementation(original);

    expect(await sendHeartbeat('session_started')).toBe(false);
    const diagnostics = await readDiagnostics();
    expect(diagnostics.heartbeat).toMatchObject({ ok: false, reason: 'session_started', error: 'backend offline' });
    expect(requests.some((r) => r.url.endsWith('/ack'))).toBe(false);
    expect(fake.storage.has('activeSession')).toBe(true);
  });

  it('requestHeartbeat coalesces noisy lifecycle events into the in-flight request', async () => {
    storeAuth();
    storeSnapshot({ activeSessionId: null, policyVerified: false, rulesInstalled: 0, status: 'ok' });
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const base = new Date(Date.now() + 10 * 60_000);
      vi.setSystemTime(base);

      const first = requestHeartbeat('tab_activated', 15_000);
      const second = requestHeartbeat('tab_updated', 15_000);
      expect(second).toBe(first);
      await first;
      expect(requests.filter((r) => r.url.endsWith('/devices/heartbeat'))).toHaveLength(1);

      // Within the throttle window, a new noisy event does not send another beat.
      vi.setSystemTime(new Date(base.getTime() + 5_000));
      expect(await requestHeartbeat('web_navigation', 15_000)).toBe(false);
      expect(requests.filter((r) => r.url.endsWith('/devices/heartbeat'))).toHaveLength(1);

      // After the window, the next event is reported.
      vi.setSystemTime(new Date(base.getTime() + 20_000));
      expect(await requestHeartbeat('web_navigation', 15_000)).toBe(true);
      expect(requests.filter((r) => r.url.endsWith('/devices/heartbeat'))).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
