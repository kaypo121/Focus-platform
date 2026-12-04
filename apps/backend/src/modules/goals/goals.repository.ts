import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, isNotNull } from 'drizzle-orm';
import { DATABASE, type Database } from '../../db/db.module';
import { goals, type Goal } from '../../db/schema';

type GoalInput = {
  title: string;
  description: string;
  expectedOutcome?: string;
  deadlineAt?: string | null;
  priority?: 'low' | 'medium' | 'high' | 'critical';
  subject?: string | null;
  topic?: string | null;
  sourceText?: string | null;
  learningObjectives?: string[];
  expectedOutcomes?: string[];
  relevantCategories?: string[];
  recommendedRestrictions?: unknown[];
};

@Injectable()
export class GoalsRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async list(userId: string): Promise<Goal[]> {
    return this.db.select().from(goals).where(eq(goals.userId, userId)).orderBy(desc(goals.createdAt));
  }

  /** Goals carrying study metadata (created through Study Focus Mode). */
  async listStudy(userId: string): Promise<Goal[]> {
    return this.db
      .select()
      .from(goals)
      .where(and(eq(goals.userId, userId), isNotNull(goals.subject)))
      .orderBy(desc(goals.createdAt));
  }

  async findForUser(userId: string, id: string): Promise<Goal | undefined> {
    const [row] = await this.db
      .select()
      .from(goals)
      .where(and(eq(goals.id, id), eq(goals.userId, userId)))
      .limit(1);
    return row;
  }

  async create(userId: string, input: GoalInput): Promise<Goal> {
    const [row] = await this.db.insert(goals).values({
      userId,
      title: input.title,
      description: input.description,
      expectedOutcome: input.expectedOutcome?.trim() || null,
      deadlineAt: input.deadlineAt ? new Date(input.deadlineAt) : null,
      priority: input.priority ?? 'medium',
      subject: input.subject ?? null,
      topic: input.topic ?? null,
      sourceText: input.sourceText ?? null,
      learningObjectives: input.learningObjectives ?? [],
      expectedOutcomes: input.expectedOutcomes ?? [],
      relevantCategories: input.relevantCategories ?? [],
      recommendedRestrictions: input.recommendedRestrictions ?? [],
    }).returning();
    return row!;
  }

  async update(
    userId: string,
    id: string,
    input: Partial<GoalInput>,
  ): Promise<Goal | undefined> {
    const patch: Partial<typeof goals.$inferInsert> = { updatedAt: new Date() };
    if (input.title !== undefined) patch.title = input.title;
    if (input.description !== undefined) patch.description = input.description;
    if (input.expectedOutcome !== undefined) patch.expectedOutcome = input.expectedOutcome?.trim() || null;
    if (input.deadlineAt !== undefined) patch.deadlineAt = input.deadlineAt ? new Date(input.deadlineAt) : null;
    if (input.priority !== undefined) patch.priority = input.priority;
    if (input.subject !== undefined) patch.subject = input.subject;
    if (input.topic !== undefined) patch.topic = input.topic;
    if (input.sourceText !== undefined) patch.sourceText = input.sourceText;
    if (input.learningObjectives !== undefined) patch.learningObjectives = input.learningObjectives;
    if (input.expectedOutcomes !== undefined) patch.expectedOutcomes = input.expectedOutcomes;
    if (input.relevantCategories !== undefined) patch.relevantCategories = input.relevantCategories;
    if (input.recommendedRestrictions !== undefined) patch.recommendedRestrictions = input.recommendedRestrictions;
    const [row] = await this.db
      .update(goals)
      .set(patch)
      .where(and(eq(goals.id, id), eq(goals.userId, userId)))
      .returning();
    return row;
  }

  async delete(userId: string, id: string): Promise<boolean> {
    const rows = await this.db
      .delete(goals)
      .where(and(eq(goals.id, id), eq(goals.userId, userId)))
      .returning({ id: goals.id });
    return rows.length > 0;
  }
}
