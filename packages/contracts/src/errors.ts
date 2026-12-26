import { z } from 'zod';

/**
 * Structured API errors. Every error response produced by the API has this
 * shape so clients can branch on `code` and support can trace `requestId`.
 */
export const API_ERROR_CODES = [
  'VALIDATION_ERROR',
  'UNAUTHENTICATED',
  'INVALID_CREDENTIALS',
  'TOKEN_EXPIRED',
  'TOKEN_REUSED',
  'FORBIDDEN',
  'RESOURCE_NOT_FOUND',
  'CONFLICT',
  'RATE_LIMITED',
  'IDEMPOTENCY_CONFLICT',
  'SESSION_NOT_ACTIVE',
  'SESSION_STATE_INVALID',
  'SESSION_EXPIRED',
  'COOLDOWN_ACTIVE',
  'CLASSIFIER_UNAVAILABLE',
  'BUDGET_EXHAUSTED',
  'KILL_SWITCH_ACTIVE',
  'INTERNAL_ERROR',
] as const;

export type ApiErrorCode = (typeof API_ERROR_CODES)[number];

export const apiErrorSchema = z.object({
  code: z.enum(API_ERROR_CODES),
  message: z.string(),
  requestId: z.string(),
  details: z.record(z.string(), z.unknown()).optional(),
});

export type ApiErrorBody = z.infer<typeof apiErrorSchema>;

export const HEALTH_STATUSES = ['ok', 'degraded', 'down'] as const;
export type HealthStatus = (typeof HEALTH_STATUSES)[number];
