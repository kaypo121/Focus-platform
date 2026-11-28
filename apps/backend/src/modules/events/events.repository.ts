import { Inject, Injectable } from '@nestjs/common';
import { DATABASE, type Database } from '../../db/db.module';
import { activityEvents } from '../../db/schema';
import type { ActivityEvent } from '@focusguard/contracts';

@Injectable()
export class EventsRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  /** Idempotent insert: client event ids are UUID primary keys. */
  async insertMany(events: ActivityEvent[]): Promise<{ inserted: string[] }> {
    if (events.length === 0) return { inserted: [] };
    const inserted = await this.db
      .insert(activityEvents)
      .values(
        events.map((event) => ({
          id: event.id,
          sessionId: event.sessionId,
          deviceId: event.deviceId,
          type: event.type,
          domain: event.payload.domain ?? null,
          payload: event.payload,
          occurredAt: new Date(event.occurredAt),
        })),
      )
      .onConflictDoNothing({ target: activityEvents.id })
      .returning({ id: activityEvents.id });
    return { inserted: inserted.map((row) => row.id) };
  }
}
