import { Inject, Injectable } from '@nestjs/common';
import { lt } from 'drizzle-orm';
import { DATABASE, type Database } from '../../db/db.module';
import { activityEvents } from '../../db/schema';

/**
 * Data retention.
 *
 * Raw activity events exist for analytics and debugging only; the session
 * summary keeps the aggregates. The window is configurable
 * (ACTIVITY_RETENTION_DAYS) and documented in docs/privacy.
 *
 * A lightweight interval is used instead of @nestjs/schedule to avoid another
 * dependency; the timer is unref'd so it never keeps the process alive.
 */
@Injectable()
export class RetentionService {
  private timer: NodeJS.Timeout | null = null;

  constructor(@Inject(DATABASE) private readonly db: Database) {}

  start(intervalMs = 6 * 60 * 60 * 1000): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.prune();
    }, intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async prune(now = new Date()): Promise<{ deletedEvents: number }> {
    const days = Number(process.env.ACTIVITY_RETENTION_DAYS ?? 30);
    const cutoff = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
    const deleted = await this.db
      .delete(activityEvents)
      .where(lt(activityEvents.createdAt, cutoff))
      .returning({ id: activityEvents.id });
    return { deletedEvents: deleted.length };
  }
}
