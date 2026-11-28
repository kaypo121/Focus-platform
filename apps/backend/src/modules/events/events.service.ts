import { Inject, Injectable } from '@nestjs/common';
import type { ActivityBatchRequest, ActivityBatchResponse, ActivityEvent } from '@focusguard/contracts';
import { AppError } from '../../common/app-error';
import { AuditService } from '../../common/audit.service';
import { SessionsService } from '../sessions/sessions.service';
import { SummariesService } from '../summaries/summaries.service';
import { EventsRepository } from './events.repository';

@Injectable()
export class EventsService {
  constructor(
    @Inject(EventsRepository) private readonly repo: EventsRepository,
    @Inject(SessionsService) private readonly sessions: SessionsService,
    @Inject(SummariesService) private readonly summaries: SummariesService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  async ingest(userId: string, input: ActivityBatchRequest): Promise<ActivityBatchResponse> {
    const accepted: ActivityEvent[] = [];
    const rejected: Array<{ id: string; reason: string }> = [];
    const authorised = new Map<string, string | null>();

    for (const event of input.events) {
      let sessionDevice: string | null;
      if (authorised.has(event.sessionId)) {
        sessionDevice = authorised.get(event.sessionId)!;
      } else {
        try {
          const session = await this.sessions.get(userId, event.sessionId);
          sessionDevice = session.deviceId;
          authorised.set(event.sessionId, sessionDevice);
        } catch {
          rejected.push({ id: event.id, reason: 'session_not_found' });
          continue;
        }
      }
      if (sessionDevice && sessionDevice !== event.deviceId) {
        rejected.push({ id: event.id, reason: 'device_mismatch' });
        continue;
      }
      // Guard against events timestamped absurdly far in the future or past.
      const occurred = Date.parse(event.occurredAt);
      if (Number.isNaN(occurred) || occurred > Date.now() + 5 * 60 * 1000 || occurred < Date.now() - 30 * 24 * 60 * 60 * 1000) {
        rejected.push({ id: event.id, reason: 'invalid_timestamp' });
        continue;
      }
      accepted.push(event);
    }

    if (accepted.length > 0) {
      const { inserted } = await this.repo.insertMany(accepted);
      const duplicates = accepted.length - inserted.length;

      const affected = new Set(accepted.map((event) => event.sessionId));
      for (const sessionId of affected) {
        await this.summaries.recompute(sessionId);
      }

      for (const event of accepted) {
        if (event.type === 'tamper_detected' || event.type === 'enforcement_degraded') {
          await this.audit.record(userId, `client.${event.type}`, {
            sessionId: event.sessionId,
            deviceId: event.deviceId,
            cause: event.payload.degradationCause,
            clockSkewMs: event.payload.clockSkewMs,
          });
        }
      }

      return {
        accepted: inserted.length,
        duplicates,
        rejected,
        serverTime: new Date().toISOString(),
      };
    }

    if (rejected.length > 0 && accepted.length === 0 && input.events.length > 0 && rejected.length === input.events.length) {
      throw AppError.validation('No events in this batch could be accepted.', { rejected });
    }
    return { accepted: 0, duplicates: 0, rejected, serverTime: new Date().toISOString() };
  }
}
