import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq } from 'drizzle-orm';
import { DATABASE, type Database } from '../../db/db.module';
import { goals, type Goal } from '../../db/schema';

@Injectable()
export class GoalsRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async list(userId: string): Promise<Goal[]> {
    return this.db.select().from(goals).where(eq(goals.userId, userId)).orderBy(desc(goals.createdAt));
  }

  async findForUser(userId: string, id: string): Promise<Goal | undefined> {
    const [row] = await this.db
      .select()
      .from(goals)
      .where(and(eq(goals.id, id), eq(goals.userId, userId)))
      .limit(1);
    return row;
  }

  async create(userId: string, input: { title: string; description: string }): Promise<Goal> {
    const [row] = await this.db.insert(goals).values({ userId, ...input }).returning();
    return row!;
  }

  async update(
    userId: string,
    id: string,
    input: Partial<{ title: string; description: string }>,
  ): Promise<Goal | undefined> {
    const [row] = await this.db
      .update(goals)
      .set({ ...input, updatedAt: new Date() })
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
