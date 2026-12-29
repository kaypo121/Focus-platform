import { TEST_BREAK, TEST_DEVICE_ID, TEST_SESSION_ID, TEST_USER_ID, buildTestPolicy } from '@focusguard/test-fixtures';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeChrome } from '../test-support/fake-chrome';

let fake: ReturnType<typeof makeChrome>;
let readDiagnostics: typeof import('./diagnostics').readDiagnostics;
let updateDiagnostics: typeof import('./diagnostics').updateDiagnostics;
let describeRestrictions: typeof import('./diagnostics').describeRestrictions;

beforeAll(async () => {
  fake = makeChrome();
  vi.stubGlobal('chrome', fake.api);
  ({ readDiagnostics, updateDiagnostics, describeRestrictions } = await import('./diagnostics'));
});

afterAll(() => {
  vi.unstubAllGlobals();
});

beforeEach(() => {
  fake.storage.clear();
});

describe('enforcement diagnostics', () => {
  it('returns safe defaults when nothing has been stored yet', async () => {
    const diagnostics = await readDiagnostics();
    expect(diagnostics).toMatchObject({
      activeSessionId: null,
      policyVersion: null,
      installedRuleIds: [],
      restrictions: [],
      heartbeat: null,
      lastReconcile: null,
      enforcementError: null,
    });
  });

  it('serialises concurrent read-modify-write updates without dropping fields', async () => {
    await Promise.all([
      updateDiagnostics({ activeSessionId: TEST_SESSION_ID, policyVersion: 1 }),
      updateDiagnostics({ installedRuleIds: [1, 2, 3] }),
      updateDiagnostics({
        heartbeat: { at: '2026-03-01T09:10:00.000Z', ok: true, reason: 'session_started' },
      }),
      updateDiagnostics({
        lastReconcile: {
          at: '2026-03-01T09:10:01.000Z',
          reason: 'policy_committed',
          redirected: 1,
          rechecked: 2,
          reloaded: 0,
          errors: 0,
        },
      }),
    ]);

    const diagnostics = await readDiagnostics();
    expect(diagnostics.activeSessionId).toBe(TEST_SESSION_ID);
    expect(diagnostics.policyVersion).toBe(1);
    expect(diagnostics.installedRuleIds).toEqual([1, 2, 3]);
    expect(diagnostics.heartbeat).toMatchObject({ ok: true, reason: 'session_started' });
    expect(diagnostics.lastReconcile).toMatchObject({ reason: 'policy_committed', redirected: 1, rechecked: 2 });
  });

  it('describes configured restrictions without any visited page data', () => {
    const policy = buildTestPolicy({
      breaks: [TEST_BREAK],
      manualRules: [
        {
          id: crypto.randomUUID(),
          kind: 'domain',
          value: 'instagram.com',
          domains: ['instagram.com', 'www.instagram.com'],
          label: 'Instagram',
        },
      ],
    });
    const restrictions = describeRestrictions(policy);
    expect(restrictions).toEqual([
      expect.objectContaining({
        value: 'instagram.com',
        label: 'Instagram',
        kind: 'domain',
        domainCount: 2,
      }),
    ]);
    expect(JSON.stringify(restrictions)).not.toMatch(/https?:\/\/|\/feed|\/watch/);
  });
});
