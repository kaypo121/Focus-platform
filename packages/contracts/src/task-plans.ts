import { z } from 'zod';

export const TASK_PLAN_STATUS = ['draft', 'approved', 'active', 'archived'] as const;
export type TaskPlanStatus = (typeof TASK_PLAN_STATUS)[number];

export const taskPlanStepSchema = z.object({
  title: z.string().min(1).max(120),
  description: z.string().max(500).default(''),
  estimatedMinutes: z.number().int().min(5).max(1440),
  kind: z.enum(['research', 'work', 'review', 'break', 'other']).default('work'),
});
export type TaskPlanStep = z.infer<typeof taskPlanStepSchema>;

export const taskPlanSchema = z.object({
  id: z.string().uuid(),
  userId: z.string().uuid(),
  goalId: z.string().uuid().nullable().optional(),
  title: z.string(),
  description: z.string(),
  expectedOutcome: z.string().nullable().optional(),
  deadlineAt: z.string().nullable().optional(),
  priority: z.enum(['low', 'medium', 'high', 'critical']).default('medium'),
  status: z.enum(TASK_PLAN_STATUS),
  summary: z.string(),
  steps: z.array(taskPlanStepSchema),
  recommendedSessionMinutes: z.number().int(),
  recommendedSessionsPerDay: z.number().int(),
  suggestedBreakMinutes: z.number().int(),
  recommendedCategories: z.array(z.string()),
  warnings: z.array(z.string()),
  aiModelVersion: z.string().nullable().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type TaskPlan = z.infer<typeof taskPlanSchema>;

export const createTaskPlanRequestSchema = z.object({
  goalId: z.string().uuid().nullable().optional(),
  title: z.string().trim().min(3).max(120),
  description: z.string().trim().min(10).max(2000),
  expectedOutcome: z.string().trim().max(500).optional().default(''),
  deadlineAt: z.string().datetime({ offset: true }).nullable().optional(),
  priority: z.enum(['low', 'medium', 'high', 'critical']).optional().default('medium'),
  availableMinutesPerDay: z.number().int().min(15).max(1440).optional().default(120),
  useAi: z.boolean().optional().default(false),
});
export type CreateTaskPlanRequest = z.infer<typeof createTaskPlanRequestSchema>;

export const approveTaskPlanRequestSchema = z.object({
  status: z.enum(['approved', 'archived']),
});
export type ApproveTaskPlanRequest = z.infer<typeof approveTaskPlanRequestSchema>;
