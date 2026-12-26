import { z } from 'zod';

export const CLASSIFIER_CATEGORIES = [
  'educational',
  'professional',
  'research',
  'news',
  'entertainment',
  'social',
  'gaming',
  'shopping',
  'adult',
  'other',
  'unknown',
] as const;
export type ClassifierCategory = (typeof CLASSIFIER_CATEGORIES)[number];

export const CLASSIFIER_DECISIONS = ['allow', 'block'] as const;
export type ClassifierDecision = (typeof CLASSIFIER_DECISIONS)[number];

/**
 * Strict structured output contract for the LLM. `.strict()` is important:
 * unknown keys are rejected rather than passed through, so a prompt-injected
 * page cannot smuggle extra fields into the decision record.
 */
export const classifierOutputSchema = z
  .object({
    decision: z.enum(CLASSIFIER_DECISIONS),
    category: z.enum(CLASSIFIER_CATEGORIES),
    confidence: z.number().min(0).max(1),
    reason: z.string().trim().min(1).max(240),
    modelVersion: z.string().trim().min(1).max(80),
  })
  .strict();
export type ClassifierOutput = z.infer<typeof classifierOutputSchema>;

export const MAX_TEXT_EXTRACT_CHARS = 1200;
export const MAX_VIDEO_DESCRIPTION_CHARS = 600;

export const pageSignalSchema = z.object({
  url: z.string().max(2048),
  title: z.string().max(300).optional(),
  textExtract: z.string().max(MAX_TEXT_EXTRACT_CHARS).optional(),
  video: z
    .object({
      videoId: z.string().max(32).optional(),
      title: z.string().max(300).optional(),
      channel: z.string().max(160).optional(),
      description: z.string().max(MAX_VIDEO_DESCRIPTION_CHARS).optional(),
    })
    .optional(),
});
export type PageSignal = z.infer<typeof pageSignalSchema>;

export const classifyRequestSchema = z.object({
  sessionId: z.string().uuid(),
  deviceId: z.string().uuid(),
  signal: pageSignalSchema,
  /**
   * Deprecated client cache hint, kept for wire compatibility. The server
   * always derives the identity from `signal.url` and ignores this value.
   */
  pageIdentity: z.string().max(512).optional(),
});
export type ClassifyRequest = z.infer<typeof classifyRequestSchema>;

export const DECISION_SOURCES = ['rule', 'cache', 'llm', 'heuristic', 'fallback'] as const;
export type DecisionSource = (typeof DECISION_SOURCES)[number];

export const classifyResponseSchema = z.object({
  decision: z.enum(['allow', 'block']),
  category: z.enum(CLASSIFIER_CATEGORIES),
  confidence: z.number().min(0).max(1),
  reason: z.string(),
  reasonCode: z.enum([
    'essential',
    'manual_block',
    'session_rule_allow',
    'ai_relevant',
    'ai_irrelevant',
    'uncertain',
    'classifier_unavailable',
  ]),
  source: z.enum(DECISION_SOURCES),
  modelVersion: z.string(),
  pageIdentity: z.string(),
  latencyMs: z.number().int().min(0),
  cachedUntil: z.string().nullable(),
});
export type ClassifyResponse = z.infer<typeof classifyResponseSchema>;

export const feedbackRequestSchema = z.object({
  sessionId: z.string().uuid(),
  pageIdentity: z.string().max(512),
  url: z.string().max(2048),
  domain: z.string().max(253),
  classifierDecision: z.enum(['allow', 'block', 'uncertain']),
  userLabel: z.enum(['relevant', 'irrelevant']),
  note: z.string().max(500).optional(),
});
export type FeedbackRequest = z.infer<typeof feedbackRequestSchema>;
