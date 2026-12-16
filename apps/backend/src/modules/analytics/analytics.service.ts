import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type {
  AnalyticsHistoryResponse,
  AnalyticsSummaryResponse,
  WeeklySummary,
} from '@focusguard/contracts';
import { DATABASE, type Database } from '../../db/db.module';
import { startOfIsoWeek } from '../sessions/sessions.service';

type WeekRow = {
  focused_seconds: number;
  completed: number;
  unlocked: number;
  blocks: number;
  overrides: number;
  uncertain: number;
  decisions: number;
  sessions: number;
};

@Injectable()
export class AnalyticsService {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async summary(userId: string): Promise<AnalyticsSummaryResponse> {
    const now = new Date();
    const currentStart = startOfIsoWeek(now);
    const currentEnd = new Date(currentStart.getTime() + 7 * 24 * 60 * 60 * 1000);
    const previousStart = new Date(currentStart.getTime() - 7 * 24 * 60 * 60 * 1000);

    const [current, previous, classifier, activeDays] = await Promise.all([
      this.week(userId, currentStart, currentEnd),
      this.week(userId, previousStart, currentStart),
      this.classifierStats(userId, currentStart, currentEnd),
      this.activeDays(userId, currentStart, currentEnd),
    ]);

    const totalDecisions = current.decisionsTotal + current.uncertainDecisions;
    return {
      current,
      previous,
      activeDays,
      classifier: {
        uncertainRate:
          current.decisionsTotal + current.uncertainDecisions > 0
            ? current.uncertainDecisions / Math.max(1, current.decisionsTotal + current.uncertainDecisions)
            : 0,
        overrideRate: totalDecisions > 0 ? current.overrides / totalDecisions : 0,
        avgLatencyMs: classifier.avgLatency,
        llmCallShare: classifier.total > 0 ? classifier.llm / classifier.total : 0,
      },
      serverTime: now.toISOString(),
    };
  }

  async history(userId: string, weeks = 8): Promise<AnalyticsHistoryResponse> {
    const now = new Date();
    const currentStart = startOfIsoWeek(now);
    const from = new Date(currentStart.getTime() - (weeks - 1) * 7 * 24 * 60 * 60 * 1000);
    const rows = await this.db.execute(sql`
      select
        date_trunc('week', fs.start_at) as week_start,
        coalesce(sum(s.focused_seconds), 0)::int as focused_seconds,
        count(*)::int as sessions,
        coalesce(sum(s.blocks), 0)::int as blocks,
        coalesce(sum(s.overrides), 0)::int as overrides
      from focus_sessions fs
      left join session_summaries s on s.session_id = fs.id
      where fs.user_id = ${userId} and fs.start_at >= ${from.toISOString()}
      group by 1
      order by 1 desc
    `);
    const weeksRows = rows as unknown as Array<{
      week_start: string;
      focused_seconds: number;
      sessions: number;
      blocks: number;
      overrides: number;
    }>;
    return {
      weeks: weeksRows.map((row) => ({
        weekStart: new Date(row.week_start).toISOString(),
        focusedSeconds: Number(row.focused_seconds),
        sessions: Number(row.sessions),
        blocks: Number(row.blocks),
        overrides: Number(row.overrides),
      })),
      serverTime: now.toISOString(),
    };
  }

  private async week(userId: string, from: Date, to: Date): Promise<WeeklySummary> {
    const rows = await this.db.execute(sql`
      select
        coalesce(sum(s.focused_seconds), 0)::int as focused_seconds,
        count(*) filter (where fs.status = 'completed')::int as completed,
        count(*) filter (where fs.status = 'unlocked')::int as unlocked,
        coalesce(sum(s.blocks), 0)::int as blocks,
        coalesce(sum(s.overrides), 0)::int as overrides,
        coalesce(sum(s.uncertain), 0)::int as uncertain,
        coalesce(sum(s.decisions), 0)::int as decisions,
        count(*)::int as sessions
      from focus_sessions fs
      left join session_summaries s on s.session_id = fs.id
      where fs.user_id = ${userId} and fs.start_at >= ${from.toISOString()} and fs.start_at < ${to.toISOString()}
    `);
    const row = (rows as unknown as WeekRow[])[0];
    const sessions = Number(row?.sessions ?? 0);
    const focusedSeconds = Number(row?.focused_seconds ?? 0);
    return {
      weekStart: from.toISOString(),
      weekEnd: to.toISOString(),
      focusedSeconds,
      sessionsCompleted: Number(row?.completed ?? 0),
      sessionsUnlocked: Number(row?.unlocked ?? 0),
      blocks: Number(row?.blocks ?? 0),
      overrides: Number(row?.overrides ?? 0),
      uncertainDecisions: Number(row?.uncertain ?? 0),
      decisionsTotal: Number(row?.decisions ?? 0),
      avgSessionMinutes: sessions > 0 ? Math.round((focusedSeconds / sessions / 60) * 10) / 10 : 0,
      label: 'behavioural_indicator',
    };
  }

  private async classifierStats(userId: string, from: Date, to: Date) {
    const rows = await this.db.execute(sql`
      select
        count(*)::int as total,
        count(*) filter (where reason_code = 'uncertain')::int as uncertain,
        count(*) filter (where source in ('openai', 'ollama', 'llm'))::int as llm,
        coalesce(avg(latency_ms), 0) as avg_latency
      from classification_results
      where user_id = ${userId} and created_at >= ${from.toISOString()} and created_at < ${to.toISOString()}
    `);
    const row = (rows as unknown as Array<{ total: number; uncertain: number; llm: number; avg_latency: string | number }>)[0];
    return {
      total: Number(row?.total ?? 0),
      uncertain: Number(row?.uncertain ?? 0),
      llm: Number(row?.llm ?? 0),
      avgLatency: Math.round(Number(row?.avg_latency ?? 0)),
    };
  }

  private async activeDays(userId: string, from: Date, to: Date): Promise<number> {
    const rows = await this.db.execute(sql`
      select count(distinct date_trunc('day', start_at))::int as days
      from focus_sessions
      where user_id = ${userId} and start_at >= ${from.toISOString()} and start_at < ${to.toISOString()}
    `);
    const row = (rows as unknown as Array<{ days: number }>)[0];
    return Number(row?.days ?? 0);
  }
}
