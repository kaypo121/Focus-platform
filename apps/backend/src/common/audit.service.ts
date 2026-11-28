import { Inject, Injectable, Logger } from '@nestjs/common';
import { DATABASE, type Database } from '../db/db.module';
import { auditLogs } from '../db/schema';

/**
 * Append-only audit trail for security-relevant actions. Metadata must stay
 * non-sensitive (ids, reason categories, counts) - never tokens or page text.
 */
@Injectable()
export class AuditService {
  private readonly logger = new Logger('Audit');

  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async record(userId: string | null, action: string, metadata: Record<string, unknown> = {}): Promise<void> {
    try {
      await this.db.insert(auditLogs).values({ userId, action, metadata });
    } catch (error) {
      this.logger.warn(
        JSON.stringify({ message: 'Audit write failed', action, error: (error as Error).message }),
      );
    }
  }
}
