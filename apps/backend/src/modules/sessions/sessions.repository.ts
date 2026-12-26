import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, inArray, isNotNull, isNull, lt, or, sql } from 'drizzle-orm';
import { DATABASE, type Database } from '../../db/db.module';
import {
  activityEvents,
  emergencyReleases,
  focusSessions,
  goals,
  sessionDevices,
  sessionPolicySnapshots,
  type FocusSession,
  type SessionPolicySnapshot,
} from '../../db/schema';
import type { SessionStatus } from '@focusguard/contracts';

export type CreateSessionInput = {
  userId: string;
  goalId?: string | null;
  goalTitle: string;
  activityType?: string | null;
  activityTitle?: string | null;
  activityDescription?: string | null;
  deviceId: string;
  taskPlanId?: string | null;
  strictness: 'normal' | 'strict';
  durationMinutes: number;
  /** Completion condition; defaults to fixed_duration for ordinary sessions. */
  completionMode?: string;
  /** Hard cap for task-completion modes; null for fixed_duration. */
  maxDurationMinutes?: number | null;
  /** Session-scoped restriction values that expire with the session. */
  extraRestrictions?: unknown[];
  /** Break plan chosen before commit; null for none. */
  breakPlan?: { focusMinutes: number; breakMinutes: number } | null;
  restrictionIds: string[];
};

@Injectable()
export class SessionsRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async create(input: CreateSessionInput): Promise<FocusSession> {
    const [row] = await this.db
      .insert(focusSessions)
      .values({
        ...input,
        completionMode: input.completionMode ?? 'fixed_duration',
        maxDurationMinutes: input.maxDurationMinutes ?? null,
        extraRestrictions: input.extraRestrictions ?? [],
        breakPlan: input.breakPlan ?? null,
        status: 'configuring',
      })
      .returning();
    return row!;
  }

  async findForUser(userId: string, id: string): Promise<FocusSession | undefined> {
    const [row] = await this.db
      .select()
      .from(focusSessions)
      .where(and(eq(focusSessions.id, id), eq(focusSessions.userId, userId)))
      .limit(1);
    return row;
  }

    async findActive(userId: string, deviceId?: string): Promise<FocusSession | undefined> {
    if (deviceId) {
      const [row] = await this.db
        .select({ session: focusSessions })
        .from(focusSessions)
        .innerJoin(sessionDevices, eq(sessionDevices.sessionId, focusSessions.id))
        .where(and(eq(focusSessions.userId, userId), eq(focusSessions.status, 'active'), eq(sessionDevices.deviceId, deviceId)))
        .orderBy(desc(focusSessions.startAt))
        .limit(1);
      return row?.session;
    }
    const [row] = await this.db
      .select()
      .from(focusSessions)
      .where(and(eq(focusSessions.userId, userId), eq(focusSessions.status, 'active')))
      .orderBy(desc(focusSessions.startAt))
      .limit(1);
    return row;
  }

  async findExpiredActive(userId: string, now: Date): Promise<FocusSession[]> {
    return this.db
      .select()
      .from(focusSessions)
      .where(
        and(
          eq(focusSessions.userId, userId),
          eq(focusSessions.status, 'active'),
          lt(focusSessions.scheduledEndAt, now),
        ),
      );
  }

  /**
   * Active sessions where the user has reported the objective done but the
   * session was not finalised yet (e.g. a combined session whose minimum time
   * elapsed while the dashboard was closed).
   */
  async findActiveWithTaskCompleted(userId: string): Promise<FocusSession[]> {
    return this.db
      .select()
      .from(focusSessions)
      .where(
        and(
          eq(focusSessions.userId, userId),
          eq(focusSessions.status, 'active'),
          isNotNull(focusSessions.taskCompletedAt),
        ),
      );
  }

  async setTaskCompletedAt(sessionId: string, at: Date): Promise<FocusSession | undefined> {
    // Keep the first report timestamp: a retried or repeated report must not
    // move it or create a new completion event.
    const [row] = await this.db
      .update(focusSessions)
      .set({ taskCompletedAt: at, updatedAt: new Date() })
      .where(
        and(
          eq(focusSessions.id, sessionId),
          eq(focusSessions.status, 'active'),
          isNull(focusSessions.taskCompletedAt),
        ),
      )
      .returning();
    if (row) return row;
    const [existing] = await this.db
      .select()
      .from(focusSessions)
      .where(eq(focusSessions.id, sessionId))
      .limit(1);
    return existing;
  }

  /**
   * Optimistic transition: the row only changes when it is still in one of the
   * expected states. This is what makes "no pause / no shorten" enforceable at
   * the database level rather than in a UI.
   */
  async transition(
    id: string,
    from: SessionStatus[],
    to: SessionStatus,
    extra: Partial<{
      startAt: Date;
      scheduledEndAt: Date;
      actualEndAt: Date;
      taskCompletedAt: Date | null;
      completedReason: string;
      emergencyReleased: boolean;
      deviceId: string;
  taskPlanId?: string | null;
    }> = {},
  ): Promise<FocusSession | undefined> {
    const [row] = await this.db
      .update(focusSessions)
      .set({ ...extra, status: to, updatedAt: new Date() })
      .where(and(eq(focusSessions.id, id), inArray(focusSessions.status, from)))
      .returning();
    return row;
  }

  async insertSnapshot(input: {
    sessionId: string;
    version: number;
    policyJson: unknown;
    signature: string;
    keyId: string;
  }): Promise<SessionPolicySnapshot> {
    const [row] = await this.db.insert(sessionPolicySnapshots).values(input).returning();
    return row!;
  }

  /**
   * Commits a session and its first signed policy in one transaction. Either
   * the session becomes active with a verifiable policy, or nothing changes.
   */
  async startWithPolicy(
    sessionId: string,
    from: SessionStatus[],
    extra: { startAt: Date; scheduledEndAt: Date; deviceId: string },
    snapshot: { version: number; policyJson: unknown; signature: string; keyId: string },
  ): Promise<FocusSession | null> {
    return this.db.transaction(async (tx) => {
      const [row] = await tx
        .update(focusSessions)
        .set({ ...extra, status: 'active', updatedAt: new Date() })
        .where(and(eq(focusSessions.id, sessionId), inArray(focusSessions.status, from)))
        .returning();
      if (!row) return null;
      await tx.insert(sessionPolicySnapshots).values({ sessionId, ...snapshot });
      return row;
    });
  }

  async latestSnapshot(sessionId: string): Promise<SessionPolicySnapshot | undefined> {
    const [row] = await this.db
      .select()
      .from(sessionPolicySnapshots)
      .where(eq(sessionPolicySnapshots.sessionId, sessionId))
      .orderBy(desc(sessionPolicySnapshots.version))
      .limit(1);
    return row;
  }

  async listSnapshots(sessionId: string): Promise<SessionPolicySnapshot[]> {
    return this.db
      .select()
      .from(sessionPolicySnapshots)
      .where(eq(sessionPolicySnapshots.sessionId, sessionId))
      .orderBy(desc(sessionPolicySnapshots.version));
  }

  async history(
    userId: string,
    limit: number,
    cursor?: { createdAt: Date; id: string },
  ): Promise<FocusSession[]> {
    const conditions = [eq(focusSessions.userId, userId)];
    if (cursor) {
      conditions.push(
        or(
          lt(focusSessions.createdAt, cursor.createdAt),
          and(eq(focusSessions.createdAt, cursor.createdAt), lt(focusSessions.id, cursor.id)),
        )!,
      );
    }
    return this.db
      .select()
      .from(focusSessions)
      .where(and(...conditions))
      .orderBy(desc(focusSessions.createdAt), desc(focusSessions.id))
      .limit(limit);
  }

  /**
   * Sessions that belong to a study objective (a goal carrying study
   * metadata). Used by Study Focus Mode history so ordinary goal sessions are
   * not mixed in.
   */
  async historyForStudy(userId: string, limit: number): Promise<FocusSession[]> {
    const rows = await this.db
      .select({ session: focusSessions })
      .from(focusSessions)
      .innerJoin(goals, eq(goals.id, focusSessions.goalId))
      .where(and(eq(focusSessions.userId, userId), isNotNull(goals.subject)))
      .orderBy(desc(focusSessions.createdAt))
      .limit(limit);
    return rows.map((row) => row.session);
  }

  async findEmergencyRelease(sessionId: string) {
    const [row] = await this.db
      .select()
      .from(emergencyReleases)
      .where(eq(emergencyReleases.sessionId, sessionId))
      .orderBy(desc(emergencyReleases.requestedAt))
      .limit(1);
    return row;
  }

  async createEmergencyRelease(input: {
    sessionId: string;
    userId: string;
    deviceId: string;
    reasonCategory: string;
    reason: string;
    availableAt: Date;
  }) {
    const { ...rest } = input;
    const [row] = await this.db.insert(emergencyReleases).values(rest).returning();
    return row!;
  }

  async markEmergencyReleased(id: string, input: { releasedAt: Date; keyId: string; signature: string; payload: unknown }) {
    const [row] = await this.db
      .update(emergencyReleases)
      .set(input)
      .where(eq(emergencyReleases.id, id))
      .returning();
    return row;
  }

  async countDecisions(sessionId: string): Promise<number> {
    const [row] = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(activityEvents)
      .where(and(eq(activityEvents.sessionId, sessionId), eq(activityEvents.type, 'page_decision')));
    return row?.count ?? 0;
  }

  /** Sessions that were never started are noise; expire them after a day. */
  async expireStaleConfiguring(now: Date): Promise<number> {
    const cutoff = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    const rows = await this.db
      .update(focusSessions)
      .set({ status: 'completed', completedReason: 'expired', actualEndAt: now, updatedAt: now })
      .where(
        and(
          eq(focusSessions.status, 'configuring'),
          lt(focusSessions.createdAt, cutoff),
          isNull(focusSessions.actualEndAt),
        ),
      )
      .returning({ id: focusSessions.id });
    return rows.length;
  }

  async upsertSessionDevice(input: { sessionId: string; deviceId: string; userId: string; policyVersion: number; state?: string; enforcementStatus?: string }) {
    const [row] = await this.db.insert(sessionDevices).values({
      sessionId: input.sessionId,
      deviceId: input.deviceId,
      userId: input.userId,
      policyVersion: input.policyVersion,
      state: input.state ?? 'pending',
      enforcementStatus: input.enforcementStatus ?? 'unknown',
      lastSeenAt: new Date(),
      updatedAt: new Date(),
    }).onConflictDoUpdate({
      target: [sessionDevices.sessionId, sessionDevices.deviceId],
      set: {
        policyVersion: input.policyVersion,
        state: input.state ?? 'pending',
        enforcementStatus: input.enforcementStatus ?? 'unknown',
        lastSeenAt: new Date(),
        updatedAt: new Date(),
      },
    }).returning();
    return row;
  }

  async ackSessionDevice(sessionId: string, deviceId: string, policyVersion: number, enforcementStatus: string) {
    const [row] = await this.db.update(sessionDevices).set({
      state: enforcementStatus === 'ok' ? 'enforcing' : 'degraded',
      policyVersion,
      acknowledgedAt: new Date(),
      enforcementStatus,
      lastSeenAt: new Date(),
      updatedAt: new Date(),
    }).where(and(eq(sessionDevices.sessionId, sessionId), eq(sessionDevices.deviceId, deviceId))).returning();
    return row;
  }

  async listSessionDevices(sessionId: string) {
    return this.db.select().from(sessionDevices).where(eq(sessionDevices.sessionId, sessionId)).orderBy(desc(sessionDevices.updatedAt));
  }

  async sessionHasDevice(sessionId: string, deviceId: string): Promise<boolean> {
    const [row] = await this.db.select({ id: sessionDevices.id }).from(sessionDevices)
      .where(and(eq(sessionDevices.sessionId, sessionId), eq(sessionDevices.deviceId, deviceId))).limit(1);
    return Boolean(row);
  }


}
