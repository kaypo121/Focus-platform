import { Inject, Injectable, Logger } from '@nestjs/common';
import { lt } from 'drizzle-orm';
import { CONFIG, type AppConfig } from '../../config/env';
import { DATABASE, type Database } from '../../db/db.module';
import { activityEvents, classificationCache, idempotencyKeys } from '../../db/schema';

/**
 * Data retention.
 *
 * Raw activity events exist for analytics and debugging only; the session
 * summary keeps the aggregates. The window is configurable
 * (ACTIVITY_RETENTION_DAYS) and documented in docs/privacy.
 *
 * The same periodic sweep also removes expired classifier cache entries and
 * old idempotency records so those tables do not grow without bound.
 *
 * A lightweight interval is used instead of @nestjs/schedule to avoid another
 * dependency; the timer is unref'd so it never keeps the process alive.
 */
@Injectable()
export class RetentionService {
  private readonly logger = new Logger('RetentionService');
  private timer: NodeJS.Timeout | null = null;

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  start(intervalMs = 6 * 60 * 60 * 1000): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.prune().catch((error: unknown) => {
        this.logger.warn(
          JSON.stringify({
            message: 'Retention prune failed',
            errorType: error instanceof Error ? error.name : 'unknown',
          }),
        );
      });
    }, intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async prune(now = new Date()): Promise<{ deletedEvents: number; deletedCache: number; deletedIdempotency: number }> {
    const cutoff = new Date(now.getTime() - this.config.ACTIVITY_RETENTION_DAYS * 24 * 60 * 60 * 1000);
    const deleted = await this.db
      .delete(activityEvents)
      .where(lt(activityEvents.createdAt, cutoff))
      .returning({ id: activityEvents.id });
    const deletedCache = await this.db
      .delete(classificationCache)
      .where(lt(classificationCache.expiresAt, now))
      .returning({ id: classificationCache.id });
    const idempotencyCutoff = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    const deletedIdempotency = await this.db
      .delete(idempotencyKeys)
      .where(lt(idempotencyKeys.createdAt, idempotencyCutoff))
      .returning({ id: idempotencyKeys.id });
    return {
      deletedEvents: deleted.length,
      deletedCache: deletedCache.length,
      deletedIdempotency: deletedIdempotency.length,
    };
  }
}
