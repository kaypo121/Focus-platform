import { z } from 'zod';

export const GOAL_PRIORITIES = ['low', 'medium', 'high', 'critical'] as const;
export type GoalPriority = (typeof GOAL_PRIORITIES)[number];

export const goalSchema = z.object({
  id: z.string().uuid(),
  title: z.string(),
  description: z.string(),
  expectedOutcome: z.string().nullable().optional(),
  deadlineAt: z.string().nullable().optional(),
  priority: z.enum(GOAL_PRIORITIES).default('medium'),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Goal = z.infer<typeof goalSchema>;

export const createGoalRequestSchema = z.object({
  title: z.string().trim().min(3, 'Give your goal a title of at least 3 characters.').max(120),
  description: z
    .string()
    .trim()
    .min(10, 'Describe what you intend to accomplish (at least 10 characters).')
    .max(2000),
  expectedOutcome: z.string().trim().max(500).optional().default(''),
  deadlineAt: z.string().datetime({ offset: true }).nullable().optional(),
  priority: z.enum(GOAL_PRIORITIES).optional().default('medium'),
});
export type CreateGoalRequest = z.infer<typeof createGoalRequestSchema>;

export const updateGoalRequestSchema = createGoalRequestSchema.partial();
export type UpdateGoalRequest = z.infer<typeof updateGoalRequestSchema>;

export const goalListSchema = z.object({ goals: z.array(goalSchema) });
export type GoalList = z.infer<typeof goalListSchema>;

export const focusPlanRequestSchema = z.object({
  goalId: z.string().uuid().optional(),
  title: z.string().trim().min(3).max(120),
  description: z.string().trim().min(10).max(2000),
  expectedOutcome: z.string().trim().max(500).optional().default(''),
  deadlineAt: z.string().datetime({ offset: true }).nullable().optional(),
  priority: z.enum(GOAL_PRIORITIES).optional().default('medium'),
  availableMinutesPerDay: z.number().int().min(15).max(1440).optional().default(120),
});
export type FocusPlanRequest = z.infer<typeof focusPlanRequestSchema>;

export const focusPlanSchema = z.object({
  summary: z.string(),
  taskBreakdown: z.array(z.object({
    title: z.string(),
    description: z.string(),
    estimatedMinutes: z.number().int().min(5),
  })),
  recommendedSessionMinutes: z.number().int().min(15).max(180),
  recommendedSessionsPerDay: z.number().int().min(1).max(12),
  suggestedBreakMinutes: z.number().int().min(5).max(60),
  recommendedCategories: z.array(z.string()),
  warnings: z.array(z.string()),
  deadlineAware: z.boolean(),
});
export type FocusPlan = z.infer<typeof focusPlanSchema>;
