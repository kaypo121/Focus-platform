import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, gt, lte, sql } from 'drizzle-orm';
import { DATABASE, type Database } from '../../db/db.module';
import {
  classificationCache,
  classificationFeedback,
  classificationResults,
  dailyUsage,
} from '../../db/schema';

export type CacheRow = {
  decision: string;
  category: string;
  confidence: number;
  reason: string;
  modelVersion: string;
  source: string;
  expiresAt: Date;
};

@Injectable()
export class ClassificationRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async getCache(goalId: string, cacheKey: string, now: Date): Promise<CacheRow | undefined> {
    const [row] = await this.db
      .select()
      .from(classificationCache)
      .where(
        and(
          eq(classificationCache.goalId, goalId),
          eq(classificationCache.cacheKey, cacheKey),
          gt(classificationCache.expiresAt, now),
        ),
      )
      .limit(1);
    if (!row) return undefined;
    return {
      decision: row.decision,
      category: row.category,
      confidence: Number(row.confidence),
      reason: row.reason,
      modelVersion: row.modelVersion,
      source: row.source,
      expiresAt: row.expiresAt,
    };
  }

  async putCache(input: {
    goalId: string;
    cacheKey: string;
    decision: string;
    category: string;
    confidence: number;
    reason: string;
    modelVersion: string;
    source: string;
    expiresAt: Date;
  }): Promise<void> {
    await this.db
      .insert(classificationCache)
      .values({
        ...input,
        confidence: input.confidence.toFixed(3),
      })
      .onConflictDoUpdate({
        target: [classificationCache.goalId, classificationCache.cacheKey],
        set: {
          decision: input.decision,
          category: input.category,
          confidence: input.confidence.toFixed(3),
          reason: input.reason,
          modelVersion: input.modelVersion,
          source: input.source,
          createdAt: new Date(),
          expiresAt: input.expiresAt,
        },
      });
  }

  async insertResult(input: {
    sessionId: string;
    userId: string;
    goalId: string | null;
    pageIdentity: string;
    url: string;
    decision: string;
    category: string;
    confidence: number;
    reason: string;
    reasonCode: string;
    source: string;
    modelVersion: string;
    latencyMs: number;
  }): Promise<string> {
    const [row] = await this.db
      .insert(classificationResults)
      .values({
        sessionId: input.sessionId,
        userId: input.userId,
        goalId: input.goalId,
        pageIdentity: input.pageIdentity,
        urlHash: createHash('sha256').update(input.url).digest('hex'),
        decision: input.decision,
        category: input.category,
        confidence: input.confidence.toFixed(3),
        reason: input.reason,
        reasonCode: input.reasonCode,
        source: input.source,
        modelVersion: input.modelVersion,
        latencyMs: input.latencyMs,
      })
      .returning({ id: classificationResults.id });
    return row!.id;
  }

  async getUsage(userId: string, day: string): Promise<{ calls: number; costUsd: number }> {
    const [row] = await this.db
      .select()
      .from(dailyUsage)
      .where(and(eq(dailyUsage.userId, userId), eq(dailyUsage.day, day)))
      .limit(1);
    return { calls: row?.llmCalls ?? 0, costUsd: Number(row?.costUsd ?? 0) };
  }

  async recordUsage(userId: string, day: string, usage: { promptTokens: number; completionTokens: number; costUsd: number }): Promise<void> {
    await this.db
      .insert(dailyUsage)
      .values({
        userId,
        day,
        llmCalls: 1,
        promptTokens: usage.promptTokens,
        completionTokens: usage.completionTokens,
        costUsd: usage.costUsd.toFixed(6),
      })
      .onConflictDoUpdate({
        target: [dailyUsage.userId, dailyUsage.day],
        set: {
          llmCalls: sql`${dailyUsage.llmCalls} + 1`,
          promptTokens: sql`${dailyUsage.promptTokens} + ${usage.promptTokens}`,
          completionTokens: sql`${dailyUsage.completionTokens} + ${usage.completionTokens}`,
          costUsd: sql`${dailyUsage.costUsd} + ${usage.costUsd.toFixed(6)}::numeric`,
        },
      });
  }

  async findResultForFeedback(sessionId: string, pageIdentity: string) {
    const [row] = await this.db
      .select()
      .from(classificationResults)
      .where(
        and(
          eq(classificationResults.sessionId, sessionId),
          eq(classificationResults.pageIdentity, pageIdentity),
        ),
      )
      .orderBy(desc(classificationResults.createdAt))
      .limit(1);
    return row;
  }

  async insertFeedback(input: {
    resultId: string | null;
    userId: string;
    sessionId: string;
    pageIdentity: string;
    domain: string;
    classifierDecision: string;
    userLabel: string;
    note: string | null;
  }): Promise<string> {
    const [row] = await this.db.insert(classificationFeedback).values(input).returning({
      id: classificationFeedback.id,
    });
    return row!.id;
  }

  async deleteExpiredCache(now: Date): Promise<number> {
    const rows = await this.db
      .delete(classificationCache)
      .where(lte(classificationCache.expiresAt, now))
      .returning({ id: classificationCache.id });
    return rows.length;
  }
}
