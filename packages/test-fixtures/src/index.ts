import { domainsForCategory } from '@focusguard/contracts';
import type { SessionPolicy } from '@focusguard/policy-schema';

export const TEST_SESSION_ID = '11111111-1111-4111-8111-111111111111';
export const TEST_USER_ID = '22222222-2222-4222-8222-222222222222';
export const TEST_DEVICE_ID = '33333333-3333-4333-8333-333333333333';
export const TEST_GOAL_ID = '44444444-4444-4444-8444-444444444444';
export const TEST_START = '2026-03-01T09:00:00.000Z';
export const TEST_END = '2026-03-01T10:00:00.000Z';
export const TEST_NOW = new Date('2026-03-01T09:30:00.000Z');

export const instagramRule = {
  id: '55555555-5555-4555-8555-555555555555',
  kind: 'domain' as const,
  value: 'instagram.com',
  domains: ['instagram.com'],
  label: 'instagram.com',
};

export const socialCategoryRule = {
  id: '66666666-6666-4666-8666-666666666666',
  kind: 'category' as const,
  value: 'social_media',
  domains: domainsForCategory('social_media'),
  label: 'Social media',
};

/** Builds a fully valid policy; every field can be overridden per test. */
export function buildTestPolicy(overrides: Partial<SessionPolicy> = {}): SessionPolicy {
  return {
    schemaVersion: 1,
    policyVersion: 1,
    sessionId: TEST_SESSION_ID,
    userId: TEST_USER_ID,
    deviceId: TEST_DEVICE_ID,
    goal: {
      id: TEST_GOAL_ID,
      title: 'Learn Python',
      description: 'Understand Python and build an inventory management application.',
    },
    startAt: TEST_START,
    endAt: TEST_END,
    strictness: 'strict',
    manualRules: [instagramRule],
    essential: {
      domains: ['accounts.google.com', 'focusguard.app'],
      urlPrefixes: ['chrome-extension://'],
    },
    sessionRules: { allowDomains: [] },
    uncertainty: { mode: 'allow_with_prompt', promptSeconds: 8 },
    classification: { enabled: true, minConfidence: 0.6 },
    issuedAt: '2026-03-01T08:59:00.000Z',
    keyId: 'test-key',
    nonce: 'nonce-0123456789abcdef',
    ...overrides,
  };
}

export type PolicyVector = {
  name: string;
  description: string;
  policy: SessionPolicy;
  now: string;
  activity: {
    url: string;
    host?: string;
    classification?: {
      decision: 'allow' | 'block';
      confidence: number;
      category: string;
      source: 'cache' | 'llm' | 'heuristic' | 'fallback';
      modelVersion: string;
    } | null;
  };
  expected: {
    decision: 'allow' | 'block' | 'uncertain';
    reasonCode: string;
    ruleId?: string;
  };
};

const pythonAllow = {
  decision: 'allow' as const,
  confidence: 0.95,
  category: 'educational',
  source: 'llm' as const,
  modelVersion: 'test-model',
};

const entertainmentBlock = {
  decision: 'block' as const,
  confidence: 0.91,
  category: 'entertainment',
  source: 'llm' as const,
  modelVersion: 'test-model',
};

/** A 60-minute session with one planned break from 09:25 to 09:35 (ADR-0015). */
export const TEST_BREAK = { startAt: '2026-03-01T09:25:00.000Z', endAt: '2026-03-01T09:35:00.000Z' };

export const POLICY_VECTORS: PolicyVector[] = [
  {
    name: 'essential-browser-page',
    description: 'Browser internal pages are always allowed, even during strict sessions.',
    policy: buildTestPolicy(),
    now: TEST_NOW.toISOString(),
    activity: { url: 'chrome://settings/privacy' },
    expected: { decision: 'allow', reasonCode: 'essential' },
  },
  {
    name: 'essential-configured-domain',
    description: 'Domains listed as essential in the policy are allowed.',
    policy: buildTestPolicy(),
    now: TEST_NOW.toISOString(),
    activity: { url: 'https://accounts.google.com/signin' },
    expected: { decision: 'allow', reasonCode: 'essential' },
  },
  {
    name: 'manual-block-overrides-ai-allow',
    description: 'AI saying a blocked site is relevant must never reopen it.',
    policy: buildTestPolicy(),
    now: TEST_NOW.toISOString(),
    activity: {
      url: 'https://www.instagram.com/p/python-tutorial/',
      classification: pythonAllow,
    },
    expected: { decision: 'block', reasonCode: 'manual_block', ruleId: instagramRule.id },
  },
  {
    name: 'manual-block-subdomain',
    description: 'Subdomains of a blocked domain are blocked.',
    policy: buildTestPolicy(),
    now: TEST_NOW.toISOString(),
    activity: { url: 'https://m.instagram.com/' },
    expected: { decision: 'block', reasonCode: 'manual_block', ruleId: instagramRule.id },
  },
  {
    name: 'manual-block-lookalike-domain',
    description: 'A domain that merely contains the blocked text is not blocked by it.',
    policy: buildTestPolicy(),
    now: TEST_NOW.toISOString(),
    activity: { url: 'https://notinstagram.com/python', classification: pythonAllow },
    expected: { decision: 'allow', reasonCode: 'ai_relevant' },
  },
  {
    name: 'category-block-expanded',
    description: 'Category rules are expanded to domains inside the signed policy.',
    policy: buildTestPolicy({ manualRules: [socialCategoryRule] }),
    now: TEST_NOW.toISOString(),
    activity: { url: 'https://www.tiktok.com/@user/video/1', classification: pythonAllow },
    expected: { decision: 'block', reasonCode: 'manual_block', ruleId: socialCategoryRule.id },
  },
  {
    name: 'relevant-page-allowed',
    description: 'A page classified as relevant to the goal is allowed.',
    policy: buildTestPolicy(),
    now: TEST_NOW.toISOString(),
    activity: { url: 'https://docs.python.org/3/tutorial/', classification: pythonAllow },
    expected: { decision: 'allow', reasonCode: 'ai_relevant' },
  },
  {
    name: 'irrelevant-page-blocked',
    description: 'A confidently irrelevant page is blocked by the policy engine.',
    policy: buildTestPolicy(),
    now: TEST_NOW.toISOString(),
    activity: {
      url: 'https://www.youtube.com/watch?v=funnycats01',
      classification: entertainmentBlock,
    },
    expected: { decision: 'block', reasonCode: 'ai_irrelevant' },
  },
  {
    name: 'low-confidence-uncertain',
    description: 'Low-confidence classifications are allowed with a prompt, not blocked.',
    policy: buildTestPolicy(),
    now: TEST_NOW.toISOString(),
    activity: {
      url: 'https://example.com/article',
      classification: { ...entertainmentBlock, confidence: 0.42 },
    },
    expected: { decision: 'uncertain', reasonCode: 'uncertain' },
  },
  {
    name: 'classifier-unavailable',
    description: 'When no classification exists the page is allowed with a prompt.',
    policy: buildTestPolicy(),
    now: TEST_NOW.toISOString(),
    activity: { url: 'https://example.com/article', classification: null },
    expected: { decision: 'uncertain', reasonCode: 'classifier_unavailable' },
  },
  {
    name: 'classifier-disabled',
    description: 'A disabled classifier never blocks; enforcement rules still apply.',
    policy: buildTestPolicy({ classification: { enabled: false, minConfidence: 0.6 } }),
    now: TEST_NOW.toISOString(),
    activity: { url: 'https://example.com/article', classification: pythonAllow },
    expected: { decision: 'uncertain', reasonCode: 'classifier_unavailable' },
  },
  {
    name: 'expired-policy-inactive',
    description: 'An expired policy stops enforcing and must not remain active.',
    policy: buildTestPolicy(),
    now: '2026-03-01T10:00:01.000Z',
    activity: { url: 'https://www.instagram.com/' },
    expected: { decision: 'allow', reasonCode: 'session_expired' },
  },
  {
    name: 'not-yet-started',
    description: 'A policy that has not started yet does not enforce.',
    policy: buildTestPolicy(),
    now: '2026-03-01T08:59:00.000Z',
    activity: { url: 'https://www.instagram.com/' },
    expected: { decision: 'allow', reasonCode: 'session_not_started' },
  },
  {
    name: 'session-allowlist-before-ai',
    description: 'Session allowlists are applied before AI classification.',
    policy: buildTestPolicy({ sessionRules: { allowDomains: ['github.com'] } }),
    now: TEST_NOW.toISOString(),
    activity: {
      url: 'https://github.com/openai/openai-python',
      classification: entertainmentBlock,
    },
    expected: { decision: 'allow', reasonCode: 'session_rule_allow' },
  },
  {
    name: 'session-page-allow-exact',
    description: 'A configured learning page is allowed without opening other pages on the same platform.',
    policy: buildTestPolicy({
      sessionRules: {
        allowDomains: [],
        allowPages: [{ pageIdentity: 'youtube.com/watch?v=dQw4w9WgXcQ', label: 'Lecture' }],
      },
    }),
    now: TEST_NOW.toISOString(),
    activity: {
      url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=30s',
      classification: entertainmentBlock,
    },
    expected: { decision: 'allow', reasonCode: 'session_rule_allow' },
  },
  {
    name: 'session-page-allow-other-page-not-opened',
    description: 'A page allow rule does not allow a different page on the same shared platform.',
    policy: buildTestPolicy({
      sessionRules: {
        allowDomains: [],
        allowPages: [{ pageIdentity: 'youtube.com/watch?v=dQw4w9WgXcQ', label: 'Lecture' }],
      },
    }),
    now: TEST_NOW.toISOString(),
    activity: {
      url: 'https://www.youtube.com/watch?v=funnycats01',
      classification: entertainmentBlock,
    },
    expected: { decision: 'block', reasonCode: 'ai_irrelevant' },
  },
  {
    name: 'manual-block-beats-session-allowlist',
    description: 'A session allowlist can never reopen a manually blocked domain.',
    policy: buildTestPolicy({ sessionRules: { allowDomains: ['instagram.com'] } }),
    now: TEST_NOW.toISOString(),
    activity: {
      url: 'https://www.instagram.com/p/python-tutorial/',
      classification: pythonAllow,
    },
    expected: { decision: 'block', reasonCode: 'manual_block', ruleId: instagramRule.id },
  },
  {
    name: 'manual-block-beats-session-page-allow',
    description: 'A page allow rule on a manually blocked domain is still blocked.',
    policy: buildTestPolicy({
      sessionRules: {
        allowDomains: [],
        allowPages: [{ pageIdentity: 'instagram.com/p/python-tutorial', label: 'Post' }],
      },
    }),
    now: TEST_NOW.toISOString(),
    activity: {
      url: 'https://www.instagram.com/p/python-tutorial/',
      classification: pythonAllow,
    },
    expected: { decision: 'block', reasonCode: 'manual_block', ruleId: instagramRule.id },
  },
  {
    name: 'session-allowlist-expires-with-policy',
    description: 'Learning resources apply only inside the committed session window.',
    policy: buildTestPolicy({ sessionRules: { allowDomains: ['docs.example'] } }),
    now: '2026-03-01T10:00:01.000Z',
    activity: { url: 'https://docs.example/lesson' },
    expected: { decision: 'allow', reasonCode: 'session_expired' },
  },
  {
    name: 'unparseable-activity-uncertain',
    description: 'Unparseable activity is surfaced as uncertain, never blocked.',
    policy: buildTestPolicy(),
    now: TEST_NOW.toISOString(),
    activity: { url: 'not a url' },
    expected: { decision: 'uncertain', reasonCode: 'uncertain' },
  },
  {
    name: 'planned-break-opens-manual-block',
    description: 'Inside a planned break a manually blocked site is allowed: the break is part of the commitment.',
    policy: buildTestPolicy({ breaks: [TEST_BREAK] }),
    now: TEST_NOW.toISOString(),
    activity: { url: 'https://www.instagram.com/' },
    expected: { decision: 'allow', reasonCode: 'break' },
  },
  {
    name: 'session-allowlist-resumes-after-break',
    description: 'A planned break opens everything; after it ends the learning resource allowlist applies again.',
    policy: buildTestPolicy({
      breaks: [TEST_BREAK],
      sessionRules: { allowDomains: ['docs.example'] },
    }),
    now: TEST_BREAK.endAt,
    activity: { url: 'https://docs.example/lesson' },
    expected: { decision: 'allow', reasonCode: 'session_rule_allow' },
  },
  {
    name: 'planned-break-skips-classification',
    description: 'Inside a planned break a confidently irrelevant page is allowed too.',
    policy: buildTestPolicy({ breaks: [TEST_BREAK] }),
    now: TEST_NOW.toISOString(),
    activity: { url: 'https://www.youtube.com/watch?v=funnycats01', classification: entertainmentBlock },
    expected: { decision: 'allow', reasonCode: 'break' },
  },
  {
    name: 'planned-break-ends-exactly',
    description: 'A break is half-open: at its end time blocking is back on.',
    policy: buildTestPolicy({ breaks: [TEST_BREAK] }),
    now: TEST_BREAK.endAt,
    activity: { url: 'https://www.instagram.com/' },
    expected: { decision: 'block', reasonCode: 'manual_block', ruleId: instagramRule.id },
  },
  {
    name: 'before-planned-break-still-blocks',
    description: 'Before a planned break starts, manual blocks apply as normal.',
    policy: buildTestPolicy({ breaks: [TEST_BREAK] }),
    now: '2026-03-01T09:24:59.000Z',
    activity: { url: 'https://www.instagram.com/' },
    expected: { decision: 'block', reasonCode: 'manual_block', ruleId: instagramRule.id },
  },
  {
    name: 'break-never-opens-browser-internals-twice',
    description: 'Essential pages stay essential during a break; the break rule does not replace them.',
    policy: buildTestPolicy({ breaks: [TEST_BREAK] }),
    now: TEST_NOW.toISOString(),
    activity: { url: 'chrome://settings/privacy' },
    expected: { decision: 'allow', reasonCode: 'essential' },
  },
  {
    name: 'invalid-confidence-uncertain',
    description: 'A classifier result with an impossible confidence is not trusted.',
    policy: buildTestPolicy(),
    now: TEST_NOW.toISOString(),
    activity: {
      url: 'https://example.com/article',
      classification: { ...pythonAllow, confidence: 1.7 },
    },
    expected: { decision: 'uncertain', reasonCode: 'uncertain' },
  },
];
