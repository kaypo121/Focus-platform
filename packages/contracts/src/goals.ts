import { z } from 'zod';

export const goalSchema = z.object({
  id: z.string().uuid(),
  title: z.string(),
  description: z.string(),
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
});
export type CreateGoalRequest = z.infer<typeof createGoalRequestSchema>;

export const updateGoalRequestSchema = createGoalRequestSchema.partial();
export type UpdateGoalRequest = z.infer<typeof updateGoalRequestSchema>;

export const goalListSchema = z.object({ goals: z.array(goalSchema) });
export type GoalList = z.infer<typeof goalListSchema>;
