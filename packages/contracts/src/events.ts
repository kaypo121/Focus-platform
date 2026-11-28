import { z } from 'zod';

/**
 * Analytics event names. These are the only events accepted by the ingestion
 * endpoint; anything else is rejected so the event stream stays trustworthy.
 */
export const EVENT_TYPES = [
  'session_prepared',
  'session_started',
  'session_completed',
  'emergency_exit',
  'page_decision',
  'block_shown',
  'override_used',
  'decision_marked_wrong',
  'enforcement_degraded',
  'tamper_detected',
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

/**
 * Payload allow-list. There is deliberately no free-form field and no field
 * that can carry page text, so page contents cannot leak into analytics.
 */
export const eventPayloadSchema = z
  .object({
    decision: z.enum(['allow', 'block', 'uncertain']).optional(),
    reasonCode: z.string().max(40).optional(),
    source: z.enum(['rule', 'cache', 'llm', 'heuristic', 'fallback']).optional(),
    category: z.string().max(40).optional(),
    confidence: z.number().min(0).max(1).optional(),
    latencyMs: z.number().int().min(0).max(120_000).optional(),
    domain: z.string().max(253).optional(),
    goalId: z.string().uuid().optional(),
    durationMinutes: z.number().int().min(0).max(1000).optional(),
    strictness: z.enum(['normal', 'strict']).optional(),
    degradationCause: z
      .enum([
        'permissions_revoked',
        'rules_missing',
        'policy_unverified',
        'clock_skew',
        'offline',
        'extension_updated',
        'unknown',
      ])
      .optional(),
    clockSkewMs: z.number().int().min(-86_400_000).max(86_400_000).optional(),
    emergencyReasonCategory: z.string().max(40).optional(),
    note: z.string().max(200).optional(),
  })
  .strict();
export type EventPayload = z.infer<typeof eventPayloadSchema>;

export const activityEventSchema = z.object({
  /** Client-generated UUID, used for idempotent ingestion. */
  id: z.string().uuid(),
  sessionId: z.string().uuid(),
  deviceId: z.string().uuid(),
  type: z.enum(EVENT_TYPES),
  occurredAt: z.string(),
  payload: eventPayloadSchema.default({}),
});
export type ActivityEvent = z.infer<typeof activityEventSchema>;

export const MAX_EVENTS_PER_BATCH = 100;

export const activityBatchRequestSchema = z.object({
  events: z.array(activityEventSchema).min(1).max(MAX_EVENTS_PER_BATCH),
});
export type ActivityBatchRequest = z.infer<typeof activityBatchRequestSchema>;

export const activityBatchResponseSchema = z.object({
  accepted: z.number().int(),
  duplicates: z.number().int(),
  rejected: z.array(z.object({ id: z.string(), reason: z.string() })).max(MAX_EVENTS_PER_BATCH),
  serverTime: z.string(),
});
export type ActivityBatchResponse = z.infer<typeof activityBatchResponseSchema>;
