import { afterEach, describe, expect, it, vi } from 'vitest';
import { studyStrategySchema, studyUnderstandingSchema } from '@focusguard/contracts';
import { RateLimitService } from '../../common/rate-limit.service';
import type { AppConfig } from '../../config/env';
import type { ClassificationRepository } from '../classification/classification.repository';
import type { FlagsService } from '../flags/flags.service';
import { StudyAiService } from './study-ai.service';

/**
 * Deterministic-fallback tests for StudyAiService.
 *
 * The heuristic path must be exercised with no LLM configured so the tests are
 * offline, fast and reproducible. The LLM path itself is only reachable with a
 * real provider and is covered by the AI evaluation harness, not here.
 */
function config(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    CLASSIFIER_PROVIDER: 'heuristic',
    CLASSIFIER_MODEL: 'heuristic-v1',
    CLASSIFIER_BASE_URL: 'https://api.openai.com/v1',
    OLLAMA_BASE_URL: 'http://localhost:11434',
    OLLAMA_MODEL: 'llama3.2',
    CLASSIFIER_API_KEY: '',
    CLASSIFIER_TIMEOUT_MS: 1000,
    CLASSIFIER_KILL_SWITCH: false,
    ...overrides,
  } as unknown as AppConfig;
}

const USER_ID = '00000000-0000-4000-8000-000000000001';

function createService(cfg: AppConfig): StudyAiService {
  const flags = {
    getBoolean: async (_key: string, fallback: boolean) => fallback,
  } as unknown as FlagsService;
  const repo = {
    getUsage: async () => ({ calls: 0, costUsd: 0 }),
    recordUsage: async () => undefined,
  } as unknown as ClassificationRepository;
  return new StudyAiService(cfg, new RateLimitService(), flags, repo);
}

const DATABASE_PROMPT =
  'I need to study Database Management. I want to understand database normalization, learn 1NF, 2NF and 3NF, and practise SQL. My examination is in 2 days.';

describe('StudyAiService deterministic fallback', () => {
  it('extracts the subject, objectives, deadline and restrictions from a database study prompt', async () => {
    const service = createService(config());
    const outcome = await service.understand(USER_ID, { naturalLanguage: DATABASE_PROMPT, availableMinutesPerDay: 120 });

    expect(outcome.degraded).toBe(true);
    expect(outcome.value.source).toBe('heuristic');
    expect(outcome.value.subject).toBe('Database Management');

    const objectives = outcome.value.learningObjectives.join(' ').toLowerCase();
    expect(objectives).toContain('normaliz');
    expect(objectives).toContain('sql');

    expect(outcome.value.deadlineAt).not.toBeNull();
    // "in 2 days" is exactly 48h away -> the deadline is judged high priority.
    expect(outcome.value.priority).toBe('high');

    expect(outcome.value.recommendedRestrictions.length).toBeGreaterThan(0);
    for (const restriction of outcome.value.recommendedRestrictions) {
      expect(restriction.kind).toBe('category');
    }
    // Never claim to be a model when it is not.
    expect(outcome.value.modelVersion).toBe('heuristic-v1');
  });

  it('produces a strict-contract-valid understanding even for vague input', async () => {
    const service = createService(config());
    const outcome = await service.understand(USER_ID, { naturalLanguage: 'I want to revise something useful today.', availableMinutesPerDay: 60 });
    expect(studyUnderstandingSchema.safeParse(outcome.value).success).toBe(true);
    expect(outcome.value.learningObjectives.length).toBeGreaterThanOrEqual(1);
  });

  it('generates a strategy that satisfies the strategy contract', async () => {
    const service = createService(config());
    const understanding = (await service.understand(USER_ID, { naturalLanguage: DATABASE_PROMPT, availableMinutesPerDay: 120 })).value;
    const outcome = await service.strategize(USER_ID, { understanding, availableMinutesPerDay: 120 });

    expect(outcome.value.source).toBe('heuristic');
    expect(studyStrategySchema.safeParse(outcome.value).success).toBe(true);
    expect(outcome.value.activities.length).toBeGreaterThanOrEqual(1);
    expect(outcome.value.focusSessionMinutes).toBeGreaterThanOrEqual(15);
    expect(outcome.value.deadlineAware).toBe(true);
    // A completed timer is never presented as proof of learning.
    expect(outcome.value.warnings.join(' ').toLowerCase()).toContain('not proof of learning');
  });

  it('falls back to the heuristic when the LLM is disabled by the kill switch', async () => {
    const service = createService(config({ CLASSIFIER_PROVIDER: 'openai', CLASSIFIER_KILL_SWITCH: true }));
    const outcome = await service.understand(USER_ID, { naturalLanguage: DATABASE_PROMPT, availableMinutesPerDay: 120 });
    expect(outcome.degraded).toBe(true);
    expect(outcome.value.source).toBe('heuristic');
  });

  it('falls back when an openai provider is selected without an API key', async () => {
    const service = createService(config({ CLASSIFIER_PROVIDER: 'openai', CLASSIFIER_API_KEY: '' }));
    const outcome = await service.understand(USER_ID, { naturalLanguage: DATABASE_PROMPT, availableMinutesPerDay: 120 });
    expect(outcome.degraded).toBe(true);
    expect(outcome.warnings.length).toBeGreaterThan(0);
  });
});

describe('StudyAiService Ollama authentication', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('sends Bearer authentication when OLLAMA_API_KEY is configured', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push({ url, init });

        return {
          ok: true,
          status: 200,
          json: async () => ({
            message: { content: '{}' },
            prompt_eval_count: 10,
            eval_count: 5,
          }),
        } as Response;
      }),
    );

    const service = createService(
      config({
        CLASSIFIER_PROVIDER: 'ollama',
        OLLAMA_API_KEY: 'test-ollama-secret',
      }),
    );

    await service.understand(USER_ID, {
      naturalLanguage: DATABASE_PROMPT,
      availableMinutesPerDay: 120,
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('http://localhost:11434/api/chat');

    const headers = calls[0]!.init?.headers as Record<string, string>;

    expect(headers.authorization).toBe('Bearer test-ollama-secret');
    expect(headers['content-type']).toBe('application/json');
  });

  it('does not send Authorization when OLLAMA_API_KEY is empty', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push({ url, init });

        return {
          ok: true,
          status: 200,
          json: async () => ({
            message: { content: '{}' },
          }),
        } as Response;
      }),
    );

    const service = createService(
      config({
        CLASSIFIER_PROVIDER: 'ollama',
        OLLAMA_API_KEY: '',
      }),
    );

    await service.understand(USER_ID, {
      naturalLanguage: DATABASE_PROMPT,
      availableMinutesPerDay: 120,
    });

    expect(calls).toHaveLength(1);

    const headers = calls[0]!.init?.headers as Record<string, string>;

    expect(headers.authorization).toBeUndefined();
    expect(headers['content-type']).toBe('application/json');
  });
});
