import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, sql } from 'drizzle-orm';
import { DATABASE, type Database } from '../../db/db.module';
import { activityEvents, emergencyReleases, focusSessions, sessionSummaries } from '../../db/schema';

export type RecomputeResult = {
  sessionId: string;
  focusedSeconds: number;
  blocks: number;
  overrides: number;
  uncertain: number;
  decisions: number;
  completionStatus: string;
};

/**
 * Derives session summaries from raw events. Kept in its own module so both
 * the sessions lifecycle and the event ingestion path can call it without a
 * circular dependency between those modules.
 */
@Injectable()
export class SummariesService {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async recompute(sessionId: string, completionStatus?: string): Promise<RecomputeResult | null> {
    const [session] = await this.db
      .select()
      .from(focusSessions)
      .where(eq(focusSessions.id, sessionId))
      .limit(1);
    if (!session) return null;

    const counts = await this.db.execute(sql`
      select
        count(*) filter (where type = 'page_decision')::int as decisions,
        count(*) filter (where type = 'page_decision' and payload->>'decision' = 'block')::int as blocks,
        count(*) filter (where type = 'page_decision' and payload->>'decision' = 'uncertain')::int as uncertain,
        count(*) filter (where type = 'override_used')::int as overrides
      from activity_events
      where session_id = ${sessionId}
    `);

    const row = (counts as unknown as Array<{ decisions: number; blocks: number; uncertain: number; overrides: number }>)[0];
    const decisions = Number(row?.decisions ?? 0);
    const blocks = Number(row?.blocks ?? 0);
    const uncertain = Number(row?.uncertain ?? 0);
    const overrides = Number(row?.overrides ?? 0);

    const focusedSeconds = computeFocusedSeconds(session.startAt, session.scheduledEndAt, session.actualEndAt);
    const status =
      completionStatus ??
      (session.emergencyReleased ? 'unlocked' : session.actualEndAt ? 'completed' : 'incomplete');

    const values = { focusedSeconds, blocks, overrides, uncertain, decisions, completionStatus: status };

    await this.db
      .insert(sessionSummaries)
      .values({ sessionId, ...values })
      .onConflictDoUpdate({
        target: sessionSummaries.sessionId,
        set: { ...values, updatedAt: new Date() },
      });

    return { sessionId, ...values };
  }

  async get(sessionId: string): Promise<RecomputeResult | null> {
    const [row] = await this.db
      .select()
      .from(sessionSummaries)
      .where(eq(sessionSummaries.sessionId, sessionId))
      .limit(1);
    if (!row) return null;
    return {
      sessionId,
      focusedSeconds: row.focusedSeconds,
      blocks: row.blocks,
      overrides: row.overrides,
      uncertain: row.uncertain,
      decisions: row.decisions,
      completionStatus: row.completionStatus,
    };
  }

  /** Behavioural indicator for the session summary: most blocked hosts. */
  async topBlockedDomains(sessionId: string, limit = 5): Promise<Array<{ domain: string; count: number }>> {
    const rows = await this.db.execute(sql`
      select coalesce(payload->>'domain', 'unknown') as domain, count(*)::int as count
      from activity_events
      where session_id = ${sessionId}
        and type = 'page_decision'
        and payload->>'decision' = 'block'
      group by 1
      order by count desc
      limit ${limit}
    `);
    return (rows as unknown as Array<{ domain: string; count: number }>).map((row) => ({
      domain: row.domain,
      count: Number(row.count),
    }));
  }

  /** Each override in the session, oldest first (PRD FR-O4). Domains only, never page content. */
  async overrideLog(sessionId: string, limit = 200): Promise<Array<{ domain: string; at: string }>> {
    const rows = await this.db
      .select({
        domain: sql<string>`coalesce(${activityEvents.payload}->>'domain', ${activityEvents.domain}, 'unknown')`,
        occurredAt: activityEvents.occurredAt,
      })
      .from(activityEvents)
      .where(and(eq(activityEvents.sessionId, sessionId), eq(activityEvents.type, 'override_used')))
      .orderBy(activityEvents.occurredAt)
      .limit(limit);
    return rows.map((row) => ({ domain: row.domain, at: row.occurredAt.toISOString() }));
  }

  async latestEmergencyRelease(sessionId: string) {
    const [row] = await this.db
      .select({
        reasonCategory: emergencyReleases.reasonCategory,
        requestedAt: emergencyReleases.requestedAt,
        availableAt: emergencyReleases.availableAt,
        releasedAt: emergencyReleases.releasedAt,
      })
      .from(emergencyReleases)
      .where(eq(emergencyReleases.sessionId, sessionId))
      .orderBy(desc(emergencyReleases.requestedAt))
      .limit(1);
    return row ?? null;
  }
}

export function computeFocusedSeconds(
  startAt: Date | null,
  scheduledEndAt: Date | null,
  actualEndAt: Date | null,
): number {
  if (!startAt) return 0;
  const end = actualEndAt ?? scheduledEndAt;
  if (!end) return 0;
  const cappedEnd = scheduledEndAt && end > scheduledEndAt ? scheduledEndAt : end;
  return Math.max(0, Math.floor((cappedEnd.getTime() - startAt.getTime()) / 1000));
}
