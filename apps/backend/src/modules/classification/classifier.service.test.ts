import type { SessionPolicy } from '@focusguard/policy-schema';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppConfig } from '../../config/env';
import type { FlagsService } from '../flags/flags.service';
import type { RateLimitService } from '../../common/rate-limit.service';
import type { SessionsService } from '../sessions/sessions.service';
import { ClassifierService } from './classifier.service';
import type { ClassificationRepository } from './classification.repository';
import type { ClassifierProvider } from './providers/classifier-provider.interface';

const SESSION_ID = '11111111-1111-4111-8111-111111111111';
const USER_ID = '22222222-2222-4222-8222-222222222222';
const DEVICE_ID = '33333333-3333-4333-8333-333333333333';
const GOAL_ID = '44444444-4444-4444-8444-444444444444';

const basePolicy = {
  schemaVersion: 1,
  policyVersion: 1,
  sessionId: SESSION_ID,
  userId: USER_ID,
  deviceId: DEVICE_ID,
  goal: {
    id: GOAL_ID,
    title: 'Learn full-stack development',
    description: 'Study React, JavaScript, Node.js APIs and PostgreSQL.',
  },
  startAt: '2020-01-01T00:00:00.000Z',
  endAt: '2100-01-01T00:00:00.000Z',
  strictness: 'strict',
  manualRules: [],
  essential: { domains: [], urlPrefixes: [] },
  sessionRules: { allowDomains: [] },
  uncertainty: { mode: 'allow_with_prompt', promptSeconds: 8 },
  classification: { enabled: true, minConfidence: 0.6 },
  issuedAt: '2019-12-31T23:59:00.000Z',
  keyId: 'test-key',
  nonce: 'test-nonce',
} satisfies SessionPolicy;

function makeHarness(policy: SessionPolicy = basePolicy) {
  const config = {
    CLASSIFIER_TIMEOUT_MS: 1_000,
    CLASSIFICATION_CACHE_TTL_DAYS: 1,
    CLASSIFIER_RATE_LIMIT_PER_MINUTE: 60,
    CLASSIFIER_DAILY_CALL_BUDGET: 100,
    CLASSIFIER_DAILY_COST_BUDGET_USD: 1,
  } as unknown as AppConfig;

  const provider = {
    name: 'heuristic' as const,
    usesLlm: false,
    modelVersion: 'test-model',
    classify: vi.fn().mockResolvedValue({
      output: {
        decision: 'allow',
        category: 'educational',
        confidence: 0.9,
        reason: 'Relevant to the goal.',
        modelVersion: 'test-model',
      },
      usage: { promptTokens: 1, completionTokens: 1, costUsd: 0 },
    }),
  } satisfies ClassifierProvider;

  const repo = {
    getCache: vi.fn().mockResolvedValue(undefined),
    putCache: vi.fn().mockResolvedValue(undefined),
    insertResult: vi.fn().mockResolvedValue(undefined),
    getUsage: vi.fn().mockResolvedValue({ calls: 0, costUsd: 0 }),
    recordUsage: vi.fn().mockResolvedValue(undefined),
  };

  const sessions = {
    assertActive: vi.fn().mockResolvedValue({ session: { id: SESSION_ID }, policy }),
  };
  const rateLimit = { consume: vi.fn().mockReturnValue({ allowed: true }) };
  const flags = { getBoolean: vi.fn().mockResolvedValue(false) };

  const service = new ClassifierService(
    config,
    provider,
    repo as unknown as ClassificationRepository,
    sessions as unknown as SessionsService,
    rateLimit as unknown as RateLimitService,
    flags as unknown as FlagsService,
  );

  return { service, provider, repo, flags, rateLimit };
}

const classify = (service: ClassifierService, signal: { title?: string; textExtract?: string } = {}) =>
  service.classify(USER_ID, {
    sessionId: SESSION_ID,
    deviceId: DEVICE_ID,
    signal: { url: 'https://example.com/page', ...signal },
    pageIdentity: 'example.com/page',
  });

describe('ClassifierService pre-classification guard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns non-blocking uncertainty for empty or generic signals without calling the provider', async () => {
    const { service, provider, flags } = makeHarness();

    const response = await classify(service, { title: 'Welcome', textExtract: 'A website.' });

    expect(response).toMatchObject({
      decision: 'allow',
      category: 'unknown',
      confidence: 0,
      reasonCode: 'uncertain',
      source: 'fallback',
      modelVersion: 'none',
    });
    expect(response.reason).toContain('Insufficient page evidence');
    expect(provider.classify).not.toHaveBeenCalled();
    expect(flags.getBoolean).not.toHaveBeenCalled();
  });

  it('keeps manual blocks ahead of the signal guard', async () => {
    const policy = {
      ...basePolicy,
      manualRules: [
        {
          id: 'manual-rule',
          kind: 'domain' as const,
          value: 'example.com',
          domains: ['example.com'],
          label: 'example.com',
        },
      ],
    } satisfies SessionPolicy;
    const { service, provider } = makeHarness(policy);

    const response = await classify(service);

    expect(response.reasonCode).toBe('manual_block');
    expect(response.decision).toBe('block');
    expect(response.modelVersion).toBe('policy-engine');
    expect(provider.classify).not.toHaveBeenCalled();
  });

  it('keeps essential domains ahead of the signal guard', async () => {
    const policy = {
      ...basePolicy,
      essential: { domains: ['example.com'], urlPrefixes: [] },
    } satisfies SessionPolicy;
    const { service, provider } = makeHarness(policy);

    const response = await classify(service);

    expect(response.reasonCode).toBe('essential');
    expect(response.decision).toBe('allow');
    expect(provider.classify).not.toHaveBeenCalled();
  });

  it('calls the provider when the page supplies meaningful evidence', async () => {
    const { service, provider } = makeHarness();

    const response = await classify(service, { title: 'React hooks documentation' });

    expect(response).toMatchObject({ decision: 'allow', reasonCode: 'ai_relevant', source: 'heuristic' });
    expect(provider.classify).toHaveBeenCalledTimes(1);
  });

  it('derives the cache identity from the URL and ignores a client-supplied identity', async () => {
    const { service, provider, repo } = makeHarness();

    const response = await service.classify(USER_ID, {
      sessionId: SESSION_ID,
      deviceId: DEVICE_ID,
      signal: { url: 'https://example.com/page', title: 'React hooks documentation' },
      pageIdentity: 'attacker.test/poisoned-entry',
    });

    expect(response.pageIdentity).toBe('example.com/page');
    expect(repo.getCache).toHaveBeenCalledWith(GOAL_ID, 'example.com/page', expect.any(Date));
    expect(repo.putCache).toHaveBeenCalledWith(
      expect.objectContaining({ goalId: GOAL_ID, cacheKey: 'example.com/page' }),
    );
    expect(repo.getCache).not.toHaveBeenCalledWith(GOAL_ID, 'attacker.test/poisoned-entry', expect.anything());
    expect(provider.classify).toHaveBeenCalledTimes(1);
  });

  it('skips the shared cache when the URL cannot yield a stable identity', async () => {
    const { service, repo } = makeHarness();

    const response = await service.classify(USER_ID, {
      sessionId: SESSION_ID,
      deviceId: DEVICE_ID,
      signal: { url: 'not a valid url https://user:secret@example.com/?token=x', title: 'React hooks documentation' },
      pageIdentity: 'example.com/page',
    });

    expect(response.pageIdentity).toBe('invalid');
    expect(repo.getCache).not.toHaveBeenCalled();
    expect(repo.putCache).not.toHaveBeenCalled();
  });
});
