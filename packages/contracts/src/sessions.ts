import { z } from 'zod';
import { breakPlanSchema } from './breaks';

export const SESSION_STATUSES = ['configuring', 'ready', 'active', 'completed', 'unlocked'] as const;
export type SessionStatus = (typeof SESSION_STATUSES)[number];

export const STRICTNESS_LEVELS = ['normal', 'strict'] as const;
export type Strictness = (typeof STRICTNESS_LEVELS)[number];

export const MIN_DURATION_MINUTES = 5;
export const MAX_DURATION_MINUTES = 480;

/**
 * Completion conditions for a committed session.
 * - fixed_duration: ends exactly at the committed end time.
 * - task_completion: ends when the user reports the task done, force-ended at
 *   the maximum duration.
 * - combined: needs half the committed time served AND the task reported done,
 *   force-ended at the maximum duration.
 * None of these introduce indefinite restrictions: every mode has a hard cap.
 */
export const COMPLETION_MODES = ['fixed_duration', 'task_completion', 'combined'] as const;
export type CompletionMode = (typeof COMPLETION_MODES)[number];

export const COMPLETION_MODE_LABELS: Record<CompletionMode, string> = {
  fixed_duration: 'Fixed duration',
  task_completion: 'Task completion (capped)',
  combined: 'Time + task completion (capped)',
};

/**
 * Session-scoped rule values applied only for the life of a session.
 *
 * `effect: 'block'` entries are manual restrictions (identical in force to saved
 * restrictions). `effect: 'allow'` entries are learning resources configured
 * before the session; they become session allowlist rules in the signed policy
 * and are always subordinate to manual restrictions. Existing persisted rows
 * without `effect` default to `block`.
 */
export const sessionRestrictionSchema = z
  .object({
    kind: z.enum(['domain', 'category', 'page']),
    value: z.string().trim().min(1).max(512),
    label: z.string().trim().max(120).default(''),
    source: z.enum(['manual', 'ai_recommended']).default('manual'),
    effect: z.enum(['block', 'allow']).default('block'),
  })
  .strict()
  .superRefine((rule, ctx) => {
    if (rule.effect === 'allow' && rule.kind === 'category') {
      ctx.addIssue({
        code: 'custom',
        message: 'Learning resources must be a domain or a specific page.',
        path: ['kind'],
      });
    }
    if (rule.effect === 'block' && rule.kind === 'page') {
      ctx.addIssue({
        code: 'custom',
        message: 'Session blocks must be a domain or a category.',
        path: ['kind'],
      });
    }
    if (rule.kind === 'category' && rule.value.length > 253) {
      ctx.addIssue({ code: 'custom', message: 'Restriction value is too long.', path: ['value'] });
    }
  });
export type SessionRestriction = z.infer<typeof sessionRestrictionSchema>;

/** A legitimate learning resource the user configures before a session starts. */
export const learningResourceSchema = z
  .object({
    /** A website domain or a full http(s) URL. The server normalises it. */
    value: z.string().trim().min(1).max(2048),
    label: z.string().trim().max(120).default(''),
  })
  .strict();
export type LearningResource = z.infer<typeof learningResourceSchema>;

export const ACTIVITY_TYPES = [
  'study',
  'coding',
  'writing',
  'reading',
  'research',
  'design',
  'meeting',
  'admin',
  'creative',
  'custom',
] as const;
export type ActivityType = (typeof ACTIVITY_TYPES)[number];

export const activitySchema = z.object({
  type: z.enum(ACTIVITY_TYPES),
  title: z.string().trim().min(2, 'Activity title is required.').max(120),
  description: z.string().trim().max(2000).optional().default(''),
});
export type Activity = z.infer<typeof activitySchema>;

export const EMERGENCY_REASON_CATEGORIES = [
  'medical',
  'family_emergency',
  'work_emergency',
  'safety',
  'other',
] as const;
export type EmergencyReasonCategory = (typeof EMERGENCY_REASON_CATEGORIES)[number];

export const prepareSessionRequestSchema = z.object({
  goalId: z.string().uuid().optional(),
  activity: activitySchema.optional(),
  durationMinutes: z.number().int().min(MIN_DURATION_MINUTES).max(MAX_DURATION_MINUTES),
  strictness: z.enum(STRICTNESS_LEVELS),
  restrictionIds: z.array(z.string().uuid()).max(100).default([]),
  /** Session-scoped restriction values (e.g. AI-recommended). */
  extraRestrictions: z.array(sessionRestrictionSchema).max(50).default([]),
  /** Explicit learning resources allowed for this session (never overrides manual blocks). */
  learningResources: z.array(learningResourceSchema).max(50).default([]),
  completionMode: z.enum(COMPLETION_MODES).default('fixed_duration'),
  maxDurationMinutes: z.number().int().min(MIN_DURATION_MINUTES).max(MAX_DURATION_MINUTES).optional(),
  /** Breaks chosen before the commitment (ADR-0015). Absent or null means none. */
  breakPlan: breakPlanSchema.nullish(),
  deviceId: z.string().uuid(),
}).superRefine((value, ctx) => {
  if (!value.goalId && !value.activity) {
    ctx.addIssue({
      code: 'custom',
      message: 'Select an activity or goal before starting a session.',
      path: ['activity'],
    });
  }
});
export type PrepareSessionRequest = z.infer<typeof prepareSessionRequestSchema>;

export const sessionSchema = z.object({
  id: z.string().uuid(),
  goalId: z.string().uuid().nullable(),
  goalTitle: z.string(),
  activityType: z.enum(ACTIVITY_TYPES).nullable().optional(),
  activityTitle: z.string().nullable().optional(),
  activityDescription: z.string().nullable().optional(),
  deviceId: z.string().uuid().nullable(),
  status: z.enum(SESSION_STATUSES),
  strictness: z.enum(STRICTNESS_LEVELS),
  completionMode: z.enum(COMPLETION_MODES),
  maxDurationMinutes: z.number().int().nullable(),
  breakPlan: breakPlanSchema.nullish(),
  durationMinutes: z.number().int(),
  startAt: z.string().nullable(),
  scheduledEndAt: z.string().nullable(),
  actualEndAt: z.string().nullable(),
  taskCompletedAt: z.string().nullable(),
  completedReason: z
    .enum(['elapsed', 'emergency_release', 'device_reported', 'expired', 'task_completed'])
    .nullable(),
  createdAt: z.string(),
});
export type FocusSession = z.infer<typeof sessionSchema>;

export const prepareSessionResponseSchema = z.object({
  session: sessionSchema,
  preview: z.object({
    goalTitle: z.string(),
    goalDescription: z.string(),
    expectedOutcome: z.string().optional(),
    activityType: z.enum(ACTIVITY_TYPES).optional(),
    activityTitle: z.string().optional(),
    activityDescription: z.string().optional(),
    durationMinutes: z.number().int(),
    startAt: z.string(),
    expectedEndAt: z.string(),
    strictness: z.enum(STRICTNESS_LEVELS),
    restrictions: z.array(z.object({ kind: z.enum(['domain', 'category']), value: z.string(), label: z.string() })),
    learningResources: z
      .array(z.object({ kind: z.enum(['domain', 'page']), value: z.string(), label: z.string() }))
      .default([]),
    warnings: z.array(z.string()),
  }),
  serverTime: z.string(),
});
export type PrepareSessionResponse = z.infer<typeof prepareSessionResponseSchema>;

export const startSessionResponseSchema = z.object({
  session: sessionSchema,
  policy: z.record(z.string(), z.unknown()),
  signature: z.string(),
  keyId: z.string(),
  serverTime: z.string(),
});
export type StartSessionResponse = z.infer<typeof startSessionResponseSchema>;

export const sessionActionResponseSchema = z.object({
  session: sessionSchema,
  serverTime: z.string(),
});
export type SessionActionResponse = z.infer<typeof sessionActionResponseSchema>;

export const activeSessionResponseSchema = z.object({
  session: sessionSchema.nullable(),
  policy: z.record(z.string(), z.unknown()).nullable(),
  signature: z.string().nullable(),
  keyId: z.string().nullable(),
  serverTime: z.string(),
});
export type ActiveSessionResponse = z.infer<typeof activeSessionResponseSchema>;

export const emergencyExitRequestSchema = z.object({
  deviceId: z.string().uuid(),
  reasonCategory: z.enum(EMERGENCY_REASON_CATEGORIES),
  reason: z.string().trim().min(10, 'Please describe the emergency (at least 10 characters).').max(500),
});
export type EmergencyExitRequest = z.infer<typeof emergencyExitRequestSchema>;

export const emergencyReleasePayloadSchema = z.object({
  kind: z.literal('emergency_release').default('emergency_release'),
  releaseId: z.string().uuid(),
  sessionId: z.string().uuid(),
  userId: z.string().uuid(),
  deviceId: z.string().uuid(),
  issuedAt: z.string(),
  notBefore: z.string(),
  expiresAt: z.string(),
  keyId: z.string(),
  nonce: z.string(),
});
export type EmergencyReleasePayload = z.infer<typeof emergencyReleasePayloadSchema>;

export const emergencyExitResponseSchema = z.object({
  cooldownSeconds: z.number().int(),
  availableAt: z.string(),
  status: z.enum(['cooldown', 'released']),
  release: z
    .object({
      payload: emergencyReleasePayloadSchema,
      signature: z.string(),
      keyId: z.string(),
    })
    .nullable(),
  session: sessionSchema,
});
export type EmergencyExitResponse = z.infer<typeof emergencyExitResponseSchema>;

export const completeSessionRequestSchema = z.object({
  deviceId: z.string().uuid(),
  endedAt: z.string(),
  reason: z.enum(['elapsed', 'device_reported']),
});
export type CompleteSessionRequest = z.infer<typeof completeSessionRequestSchema>;

/** Response to reporting the study objective done on a task/combined session. */
export const taskCompletionResponseSchema = z.object({
  completed: z.boolean(),
  session: sessionSchema,
  message: z.string(),
  serverTime: z.string(),
});
export type TaskCompletionResponse = z.infer<typeof taskCompletionResponseSchema>;

/** Valid lifecycle transitions. Anything else is rejected by the service. */
export const ALLOWED_TRANSITIONS: Record<SessionStatus, readonly SessionStatus[]> = {
  configuring: ['ready', 'completed'],
  ready: ['active', 'completed'],
  active: ['completed', 'unlocked'],
  completed: [],
  unlocked: [],
};

export function canTransition(from: SessionStatus, to: SessionStatus): boolean {
  return ALLOWED_TRANSITIONS[from]?.includes(to) ?? false;
}

/** Strict sessions may only end early through a signed emergency release. */
export function isEarlyEndAllowed(
  strictness: Strictness,
  from: SessionStatus,
  to: SessionStatus,
  viaSignedRelease: boolean,
): boolean {
  if (!canTransition(from, to)) return false;
  if (to !== 'unlocked') return true;
  if (strictness === 'normal') return true;
  return viaSignedRelease;
}

