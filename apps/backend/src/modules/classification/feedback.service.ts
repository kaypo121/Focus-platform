import { Inject, Injectable } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import type { FeedbackRequest } from '@focusguard/contracts';
import { AuditService } from '../../common/audit.service';
import { SessionsService } from '../sessions/sessions.service';
import { ClassificationRepository } from './classification.repository';
import { DATABASE, type Database } from '../../db/db.module';
import { classificationFeedback } from '../../db/schema';

@Injectable()
export class FeedbackService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(ClassificationRepository) private readonly repo: ClassificationRepository,
    @Inject(SessionsService) private readonly sessions: SessionsService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  async submit(userId: string, input: FeedbackRequest) {
    // Ownership check: the session must belong to the caller.
    await this.sessions.get(userId, input.sessionId);
    const result = await this.repo.findResultForFeedback(input.sessionId, input.pageIdentity);
    const id = await this.repo.insertFeedback({
      resultId: result?.id ?? null,
      userId,
      sessionId: input.sessionId,
      pageIdentity: input.pageIdentity,
      domain: input.domain,
      classifierDecision: input.classifierDecision,
      userLabel: input.userLabel,
      note: input.note ?? null,
    });
    await this.audit.record(userId, 'classification.feedback', {
      sessionId: input.sessionId,
      userLabel: input.userLabel,
      domain: input.domain,
    });
    return { id, createdAt: new Date().toISOString() };
  }

  async stats(userId: string) {
    const rows = await this.db
      .select({ label: classificationFeedback.userLabel, count: sql<number>`count(*)::int` })
      .from(classificationFeedback)
      .where(eq(classificationFeedback.userId, userId))
      .groupBy(classificationFeedback.userLabel);
    return {
      labels: rows.map((row) => ({ label: row.label, count: Number(row.count) })),
      total: rows.reduce((sum, row) => sum + Number(row.count), 0),
    };
  }
}
