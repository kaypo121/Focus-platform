import { z } from 'zod';

export const weeklySummarySchema = z.object({
  weekStart: z.string(),
  weekEnd: z.string(),
  focusedSeconds: z.number().int().min(0),
  sessionsCompleted: z.number().int().min(0),
  sessionsUnlocked: z.number().int().min(0),
  blocks: z.number().int().min(0),
  overrides: z.number().int().min(0),
  uncertainDecisions: z.number().int().min(0),
  decisionsTotal: z.number().int().min(0),
  avgSessionMinutes: z.number().min(0),
  /** Behavioural indicator only - explicitly not a productivity score. */
  label: z.literal('behavioural_indicator'),
});
export type WeeklySummary = z.infer<typeof weeklySummarySchema>;

export const analyticsSummaryResponseSchema = z.object({
  current: weeklySummarySchema,
  previous: weeklySummarySchema,
  activeDays: z.number().int().min(0).max(7),
  classifier: z.object({
    uncertainRate: z.number().min(0).max(1),
    overrideRate: z.number().min(0).max(1),
    avgLatencyMs: z.number().min(0),
    llmCallShare: z.number().min(0).max(1),
  }),
  serverTime: z.string(),
});
export type AnalyticsSummaryResponse = z.infer<typeof analyticsSummaryResponseSchema>;

export const sessionHistoryItemSchema = z.object({
  id: z.string().uuid(),
  goalTitle: z.string(),
  status: z.string(),
  strictness: z.string(),
  durationMinutes: z.number().int(),
  startedAt: z.string().nullable(),
  endedAt: z.string().nullable(),
  focusedSeconds: z.number().int(),
  blocks: z.number().int(),
  overrides: z.number().int(),
  completionStatus: z.string(),
});
export type SessionHistoryItem = z.infer<typeof sessionHistoryItemSchema>;

export const analyticsHistoryResponseSchema = z.object({
  weeks: z.array(
    z.object({
      weekStart: z.string(),
      focusedSeconds: z.number().int(),
      sessions: z.number().int(),
      blocks: z.number().int(),
      overrides: z.number().int(),
    }),
  ),
  serverTime: z.string(),
});
export type AnalyticsHistoryResponse = z.infer<typeof analyticsHistoryResponseSchema>;

export const sessionHistoryResponseSchema = z.object({
  items: z.array(sessionHistoryItemSchema),
  nextCursor: z.string().nullable(),
  weeklyTotals: z.array(
    z.object({ weekStart: z.string(), focusedSeconds: z.number().int(), sessions: z.number().int() }),
  ),
});
export type SessionHistoryResponse = z.infer<typeof sessionHistoryResponseSchema>;

export const sessionSummarySchema = z.object({
  sessionId: z.string().uuid(),
  goalTitle: z.string(),
  focusedSeconds: z.number().int(),
  blocks: z.number().int(),
  overrides: z.number().int(),
  uncertain: z.number().int(),
  completionStatus: z.enum(['completed', 'unlocked', 'incomplete']),
  emergencyRelease: z
    .object({ reasonCategory: z.string(), releasedAt: z.string(), cooldownSeconds: z.number().int() })
    .nullable(),
  behavioural: z.object({
    decisions: z.number().int(),
    topBlockedDomains: z.array(z.object({ domain: z.string(), count: z.number().int() })).max(5),
  }),
  /** Each override the user made, oldest first, for review after the session (PRD FR-O4). */
  overrideLog: z.array(z.object({ domain: z.string(), at: z.string() })).max(200),
  createdAt: z.string(),
});
export type SessionSummary = z.infer<typeof sessionSummarySchema>;
