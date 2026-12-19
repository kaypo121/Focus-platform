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
          goalTitle: 'Learn Python',
          status: 'active',
          strictness: 'strict',
          startAt: serverPolicy.startAt,
          scheduledEndAt: serverPolicy.endAt,
        },
        policy: serverPolicy,
        signature: serverSignature,
        keyId: key.keyId,
        serverTime: NOW.toISOString(),
      };
      return new Response(JSON.stringify(body), { status: 200 });
    }),
  );
  ({ adoptServerSession } = await import('./session-store'));
});

afterAll(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

beforeEach(() => {
  fake.storage.clear();
  fake.rules.length = 0;
  fake.updates.length = 0;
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
});
