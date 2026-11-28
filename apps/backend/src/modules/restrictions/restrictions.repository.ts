import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { DATABASE, type Database } from '../../db/db.module';
import { restrictionRules, type RestrictionRule } from '../../db/schema';

@Injectable()
export class RestrictionsRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async list(userId: string): Promise<RestrictionRule[]> {
    return this.db
      .select()
      .from(restrictionRules)
      .where(eq(restrictionRules.userId, userId))
      .orderBy(desc(restrictionRules.createdAt));
  }

  async findForUser(userId: string, id: string): Promise<RestrictionRule | undefined> {
    const [row] = await this.db
      .select()
      .from(restrictionRules)
      .where(and(eq(restrictionRules.id, id), eq(restrictionRules.userId, userId)))
      .limit(1);
    return row;
  }

  async findManyForUser(userId: string, ids: string[]): Promise<RestrictionRule[]> {
    if (ids.length === 0) return [];
    return this.db
      .select()
      .from(restrictionRules)
      .where(and(eq(restrictionRules.userId, userId), inArray(restrictionRules.id, ids)));
  }

  async create(userId: string, kind: string, value: string): Promise<RestrictionRule> {
    const [row] = await this.db
      .insert(restrictionRules)
      .values({ userId, kind, value })
      .returning();
    return row!;
  }

  async update(userId: string, id: string, value: string): Promise<RestrictionRule | undefined> {
    const [row] = await this.db
      .update(restrictionRules)
      .set({ value, updatedAt: new Date() })
      .where(and(eq(restrictionRules.id, id), eq(restrictionRules.userId, userId)))
      .returning();
    return row;
  }

  async delete(userId: string, id: string): Promise<boolean> {
    const rows = await this.db
      .delete(restrictionRules)
      .where(and(eq(restrictionRules.id, id), eq(restrictionRules.userId, userId)))
      .returning({ id: restrictionRules.id });
    return rows.length > 0;
  }
}
