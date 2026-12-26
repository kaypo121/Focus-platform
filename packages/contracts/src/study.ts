import { z } from 'zod';
import { GOAL_PRIORITIES } from './goals';
import { RESTRICTION_CATEGORIES } from './categories';
import { breakPlanSchema } from './breaks';
import {
  COMPLETION_MODES,
  COMPLETION_MODE_LABELS,
  learningResourceSchema,
  sessionRestrictionSchema,
  sessionSchema,
  type CompletionMode,
  type LearningResource,
  type SessionRestriction,
} from './sessions';

/**
 * Study Focus Mode contracts.
 *
 * A "study objective" is a goal with study metadata: the AI (or the
 * deterministic fallback) turns a natural-language description into a
 * structured understanding, then a strategy, then recommended restrictions.
 * Nothing here is enforced on its own — it feeds the existing goal/session
 * pipeline, which is what actually signs and enforces a policy.
 */

export {
  COMPLETION_MODES,
  COMPLETION_MODE_LABELS,
  learningResourceSchema,
  sessionRestrictionSchema,
  type CompletionMode,
  type LearningResource,
  type SessionRestriction,
};

export const COMPLETION_MODE_DESCRIPTIONS: Record<CompletionMode, string> = {
  fixed_duration: 'Ends exactly at the committed end time. The AI cannot end it early.',
  task_completion:
    'Ends when you report the objective done, and is force-ended at the maximum duration you set.',
  combined:
    'Requires both: at least half the committed time served AND the objective reported done, capped by the maximum duration.',
};

/** Request to understand a natural-language study description. */
export const studyUnderstandingRequestSchema = z
  .object({
    naturalLanguage: z
      .string()
      .trim()
      .min(10, 'Describe what you want to study (at least 10 characters).')
      .max(4000),
    subject: z.string().trim().max(120).optional(),
    topic: z.string().trim().max(160).optional(),
    deadlineAt: z.string().datetime({ offset: true }).nullable().optional(),
    priority: z.enum(GOAL_PRIORITIES).optional(),
    availableMinutesPerDay: z.number().int().min(15).max(1440).optional().default(120),
  })
  .strict();
export type StudyUnderstandingRequest = z.infer<typeof studyUnderstandingRequestSchema>;

/** A restriction the AI recommends, or that the user adds. */
export const recommendedRestrictionSchema = z
  .object({
    kind: z.enum(['domain', 'category']),
    value: z.string().trim().min(1).max(253),
    label: z.string().trim().min(1).max(120),
    reason: z.string().trim().min(1).max(240),
  })
  .strict();
export type RecommendedRestriction = z.infer<typeof recommendedRestrictionSchema>;

/**
 * Structured study understanding. `.strict()` is deliberate: when this is
 * produced by an LLM, unknown keys are rejected rather than trusted, so a
 * prompt-injected study description cannot smuggle extra fields into the record.
 */
export const studyUnderstandingSchema = z
  .object({
    subject: z.string().trim().min(1).max(120),
    topic: z.string().trim().min(1).max(160),
    learningObjectives: z.array(z.string().trim().min(1).max(200)).min(1).max(20),
    deadlineAt: z.string().datetime({ offset: true }).nullable(),
    priority: z.enum(GOAL_PRIORITIES),
    expectedOutcomes: z.array(z.string().trim().min(1).max(200)).max(10),
    /** Topic categories the AI judged relevant (e.g. education, programming). */
    relevantCategories: z.array(z.string().trim().min(1).max(40)).max(12),
    /** Categories the AI judged distracting for this objective. */
    recommendedRestrictions: z.array(recommendedRestrictionSchema).max(30),
    potentialDistractions: z.array(z.string().trim().min(1).max(120)).max(20),
    modelVersion: z.string().trim().min(1).max(80),
    source: z.enum(['llm', 'heuristic']),
  })
  .strict();
export type StudyUnderstanding = z.infer<typeof studyUnderstandingSchema>;

/** Result of understanding: the structured understanding plus honest provenance. */
export const studyUnderstandingResponseSchema = z
  .object({
    understanding: studyUnderstandingSchema,
    degraded: z.boolean(),
    warnings: z.array(z.string()),
    serverTime: z.string(),
  })
  .strict();
export type StudyUnderstandingResponse = z.infer<typeof studyUnderstandingResponseSchema>;

export const studyMilestoneSchema = z
  .object({
    title: z.string().trim().min(1).max(120),
    description: z.string().trim().max(500).default(''),
    estimatedMinutes: z.number().int().min(5).max(1440),
    kind: z.enum(['research', 'work', 'review', 'break', 'other']),
  })
  .strict();
export type StudyMilestone = z.infer<typeof studyMilestoneSchema>;

const studyResourceUrlSchema = z
  .string()
  .trim()
  .max(2048)
  .refine((value) => {
    try {
      const url = new URL(value);
      return url.protocol === 'https:' || url.protocol === 'http:';
    } catch {
      return false;
    }
  }, 'Resource URL must be an http:// or https:// URL');

export const studyResourceSchema = z
  .object({
    title: z.string().trim().min(1).max(160),
    url: studyResourceUrlSchema.nullable(),
    kind: z.enum(['article', 'video', 'documentation', 'practice', 'reference', 'other']),
  })
  .strict();
export type StudyResource = z.infer<typeof studyResourceSchema>;

/** AI-generated study strategy derived from the understanding and deadline. */
export const studyStrategySchema = z
  .object({
    summary: z.string().max(600),
    activities: z.array(studyMilestoneSchema).min(1).max(20),
    milestones: z.array(studyMilestoneSchema).max(20),
    resources: z.array(studyResourceSchema).max(20),
    focusSessionMinutes: z.number().int().min(15).max(180),
    sessionsPerDay: z.number().int().min(1).max(12),
    suggestedBreakMinutes: z.number().int().min(5).max(60),
    recommendedRestrictions: z.array(recommendedRestrictionSchema).max(30),
    expectedOutcomes: z.array(z.string().trim().min(1).max(200)).max(10),
    warnings: z.array(z.string()).max(20),
    deadlineAware: z.boolean(),
    modelVersion: z.string().min(1).max(80),
    source: z.enum(['llm', 'heuristic']),
  })
  .strict();
export type StudyStrategy = z.infer<typeof studyStrategySchema>;

export const studyStrategyRequestSchema = z
  .object({
    understanding: studyUnderstandingSchema,
    availableMinutesPerDay: z.number().int().min(15).max(1440).optional().default(120),
  })
  .strict();
export type StudyStrategyRequest = z.infer<typeof studyStrategyRequestSchema>;

/** Result of strategy generation: the strategy plus honest provenance. */
export const studyStrategyResponseSchema = z
  .object({
    strategy: studyStrategySchema,
    degraded: z.boolean(),
    warnings: z.array(z.string()),
    serverTime: z.string(),
  })
  .strict();
export type StudyStrategyResponse = z.infer<typeof studyStrategyResponseSchema>;

/** A persisted study objective, stored as a goal with study metadata. */
export const studyObjectiveSchema = z.object({
  id: z.string().uuid(),
  title: z.string(),
  subject: z.string(),
  topic: z.string(),
  description: z.string(),
  expectedOutcome: z.string().nullable(),
  deadlineAt: z.string().nullable(),
  priority: z.enum(GOAL_PRIORITIES),
  learningObjectives: z.array(z.string()),
  expectedOutcomes: z.array(z.string()),
  relevantCategories: z.array(z.string()),
  recommendedRestrictions: z.array(recommendedRestrictionSchema),
  sourceText: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type StudyObjective = z.infer<typeof studyObjectiveSchema>;

export const createStudyObjectiveRequestSchema = z
  .object({
    naturalLanguage: z.string().trim().min(10).max(4000),
    understanding: studyUnderstandingSchema,
  })
  .strict();
export type CreateStudyObjectiveRequest = z.infer<typeof createStudyObjectiveRequestSchema>;

export const studyObjectiveListSchema = z.object({ objectives: z.array(studyObjectiveSchema) });
export type StudyObjectiveList = z.infer<typeof studyObjectiveListSchema>;

/**
 * Guided study-session prepare request. Either reference a saved objective or
 * pass the understanding inline. AI-recommended restrictions are session
 * scoped and expire with the session; they are never written to the account's
 * standing restriction list.
 */
export const prepareStudySessionRequestSchema = z
  .object({
    objectiveId: z.string().uuid().optional(),
    understanding: studyUnderstandingSchema.optional(),
    strategy: studyStrategySchema.optional(),
    saveObjective: z.boolean().optional().default(false),
    durationMinutes: z.number().int().min(5).max(480),
    completionMode: z.enum(COMPLETION_MODES).optional().default('fixed_duration'),
    maxDurationMinutes: z.number().int().min(5).max(480).optional(),
    strictness: z.enum(['normal', 'strict']).optional().default('strict'),
    /** Explicit manual restrictions (saved rules), which always win. */
    restrictionIds: z.array(z.string().uuid()).max(100).optional().default([]),
    /** AI-recommended restrictions the user chose to apply to this session. */
    extraRestrictions: z.array(sessionRestrictionSchema).max(50).optional().default([]),
    /** Explicit learning resources allowed for this session (never overrides manual blocks). */
    learningResources: z.array(learningResourceSchema).max(50).optional().default([]),
    /** Breaks chosen before the commitment (ADR-0015). */
    breakPlan: breakPlanSchema.nullish(),
    deviceId: z.string().uuid(),
  })
  .superRefine((value, ctx) => {
    if (!value.objectiveId && !value.understanding) {
      ctx.addIssue({
        code: 'custom',
        message: 'Provide a saved objective or an inline study understanding.',
        path: ['understanding'],
      });
    }
    if (value.completionMode !== 'fixed_duration' && !value.maxDurationMinutes) {
      ctx.addIssue({
        code: 'custom',
        message: 'A maximum duration is required for task-completion modes.',
        path: ['maxDurationMinutes'],
      });
    }
  });
export type PrepareStudySessionRequest = z.infer<typeof prepareStudySessionRequestSchema>;

export const prepareStudySessionResponseSchema = z.object({
  session: sessionSchema,
  understanding: studyUnderstandingSchema.nullable(),
  strategy: studyStrategySchema.nullable(),
  appliedRestrictions: z.array(sessionRestrictionSchema),
  learningResources: z
    .array(z.object({ kind: z.enum(['domain', 'page']), value: z.string(), label: z.string() }))
    .default([]),
  warnings: z.array(z.string()),
  serverTime: z.string(),
});
export type PrepareStudySessionResponse = z.infer<typeof prepareStudySessionResponseSchema>;

export const commitStudySessionResponseSchema = z.object({
  session: sessionSchema,
  policy: z.record(z.string(), z.unknown()),
  signature: z.string(),
  keyId: z.string(),
  serverTime: z.string(),
});
export type CommitStudySessionResponse = z.infer<typeof commitStudySessionResponseSchema>;

/** Completion report shown after a study session ends. */
export const studySessionReportSchema = z.object({
  sessionId: z.string().uuid(),
  status: z.string(),
  completionMode: z.enum(COMPLETION_MODES),
  completedReason: z.string().nullable(),
  goalTitle: z.string(),
  durationMinutes: z.number().int(),
  focusedSeconds: z.number().int(),
  targetSeconds: z.number().int(),
  blocks: z.number().int(),
  overrides: z.number().int(),
  uncertain: z.number().int(),
  decisions: z.number().int(),
  topBlockedDomains: z.array(z.object({ domain: z.string(), count: z.number().int() })),
  taskCompletedAt: z.string().nullable(),
  startedAt: z.string().nullable(),
  endedAt: z.string().nullable(),
});
export type StudySessionReport = z.infer<typeof studySessionReportSchema>;

/** Report task completion inside a task-completion or combined session. */
export const reportStudyTaskCompletionSchema = z
  .object({
    deviceId: z.string().uuid(),
    note: z.string().trim().max(500).optional(),
  })
  .strict();
export type ReportStudyTaskCompletion = z.infer<typeof reportStudyTaskCompletionSchema>;

/** Study objectives plus the reports of the sessions that belong to them. */
export const studyHistoryResponseSchema = z.object({
  objectives: z.array(studyObjectiveSchema),
  sessions: z.array(studySessionReportSchema),
});
export type StudyHistoryResponse = z.infer<typeof studyHistoryResponseSchema>;

/** Categories that can be recommended as distractions (reused vocabulary). */
export const RECOMMENDABLE_RESTRICTION_CATEGORIES = RESTRICTION_CATEGORIES;
