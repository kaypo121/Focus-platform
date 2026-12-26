import { Inject, Injectable } from '@nestjs/common';
import { eq, inArray, sql } from 'drizzle-orm';
import type { AccountExportResponse } from '@focusguard/contracts';
import { DATABASE, type Database } from '../../db/db.module';
import {
  activityEvents,
  auditLogs,
  classificationFeedback,
  classificationResults,
  devices,
  emergencyReleases,
  focusSessions,
  goals,
  restrictionRules,
  sessionPolicySnapshots,
  sessionSummaries,
  users,
} from '../../db/schema';
import { AppError } from '../../common/app-error';
import { AuditService } from '../../common/audit.service';
import { RateLimitService } from '../../common/rate-limit.service';
import { CONFIG, type AppConfig } from '../../config/env';
import { verifyPassword } from '../auth/password';

@Injectable()
export class AccountService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(CONFIG) private readonly config: AppConfig,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(RateLimitService) private readonly rateLimit: RateLimitService,
  ) {}

  async export(userId: string): Promise<AccountExportResponse> {
    const [user] = await this.db.select().from(users).where(eq(users.id, userId)).limit(1);
    if (!user) throw AppError.notFound('Account');

    const sessionRows = await this.db.select().from(focusSessions).where(eq(focusSessions.userId, userId));
    const sessionIds = sessionRows.map((row) => row.id);
    const snapshots = sessionIds.length
      ? await this.db
          .select()
          .from(sessionPolicySnapshots)
          .where(inArray(sessionPolicySnapshots.sessionId, sessionIds))
      : [];

    const [deviceRows, goalRows, restrictionRows, eventRows, resultRows, feedbackRows, summaryRows, releaseRows, auditRows] =
      await Promise.all([
        this.db.select().from(devices).where(eq(devices.userId, userId)),
        this.db.select().from(goals).where(eq(goals.userId, userId)),
        this.db.select().from(restrictionRules).where(eq(restrictionRules.userId, userId)),
        sessionIds.length
          ? this.db.select().from(activityEvents).where(inArray(activityEvents.sessionId, sessionIds))
          : Promise.resolve([]),
        this.db.select().from(classificationResults).where(eq(classificationResults.userId, userId)),
        this.db.select().from(classificationFeedback).where(eq(classificationFeedback.userId, userId)),
        sessionIds.length
          ? this.db.select().from(sessionSummaries).where(inArray(sessionSummaries.sessionId, sessionIds))
          : Promise.resolve([]),
        this.db.select().from(emergencyReleases).where(eq(emergencyReleases.userId, userId)),
        this.db.select().from(auditLogs).where(eq(auditLogs.userId, userId)),
      ]);

    return {
      exportedAt: new Date().toISOString(),
      schemaVersion: 1,
      user: {
        id: user.id,
        email: user.email,
        displayName: user.displayName,
        createdAt: user.createdAt.toISOString(),
      },
      // Never export password hashes or refresh token hashes.
      devices: deviceRows.map((row) => ({
        id: row.id,
        type: row.type,
        name: row.name,
        browserVersion: row.browserVersion,
        enforcementStatus: row.enforcementStatus,
        lastSeenAt: row.lastSeenAt?.toISOString() ?? null,
        createdAt: row.createdAt.toISOString(),
      })),
      goals: goalRows.map((row) => ({
        id: row.id,
        title: row.title,
        description: row.description,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
      })),
      restrictions: restrictionRows.map((row) => ({
        id: row.id,
        kind: row.kind,
        value: row.value,
        createdAt: row.createdAt.toISOString(),
      })),
      sessions: sessionRows.map((row) => ({
        id: row.id,
        goalTitle: row.goalTitle,
        status: row.status,
        strictness: row.strictness,
        durationMinutes: row.durationMinutes,
        startAt: row.startAt?.toISOString() ?? null,
        scheduledEndAt: row.scheduledEndAt?.toISOString() ?? null,
        actualEndAt: row.actualEndAt?.toISOString() ?? null,
        completedReason: row.completedReason,
      })),
      policySnapshots: snapshots.map((row) => ({
        sessionId: row.sessionId,
        version: row.version,
        keyId: row.keyId,
        createdAt: row.createdAt.toISOString(),
        policy: row.policyJson,
        signature: row.signature,
      })),
      activityEvents: eventRows.map((row) => ({
        id: row.id,
        sessionId: row.sessionId,
        type: row.type,
        domain: row.domain,
        payload: row.payload,
        occurredAt: row.occurredAt.toISOString(),
      })),
      classificationResults: resultRows.map((row) => ({
        id: row.id,
        sessionId: row.sessionId,
        pageIdentity: row.pageIdentity,
        decision: row.decision,
        category: row.category,
        confidence: Number(row.confidence),
        reason: row.reason,
        source: row.source,
        modelVersion: row.modelVersion,
        createdAt: row.createdAt.toISOString(),
      })),
      feedback: feedbackRows.map((row) => ({
        id: row.id,
        sessionId: row.sessionId,
        pageIdentity: row.pageIdentity,
        userLabel: row.userLabel,
        note: row.note,
        createdAt: row.createdAt.toISOString(),
      })),
      summaries: summaryRows.map((row) => ({
        sessionId: row.sessionId,
        focusedSeconds: row.focusedSeconds,
        blocks: row.blocks,
        overrides: row.overrides,
        completionStatus: row.completionStatus,
      })),
      emergencyReleases: releaseRows.map((row) => ({
        id: row.id,
        sessionId: row.sessionId,
        deviceId: row.deviceId,
        reasonCategory: row.reasonCategory,
        reason: row.reason,
        requestedAt: row.requestedAt.toISOString(),
        availableAt: row.availableAt.toISOString(),
        releasedAt: row.releasedAt?.toISOString() ?? null,
        keyId: row.keyId,
        signature: row.signature,
        payload: row.payload,
      })),
      auditLogs: auditRows.map((row) => ({
        id: row.id,
        action: row.action,
        metadata: row.metadata,
        createdAt: row.createdAt.toISOString(),
      })),
      retention: {
        activityEventsDays: this.config.ACTIVITY_RETENTION_DAYS,
        classificationCacheDays: this.config.CLASSIFICATION_CACHE_TTL_DAYS,
        backups:
          'Encrypted managed backups are retained for 7 days by the database provider; deleted account data disappears as backups rotate.',
      },
    };
  }

  async delete(userId: string, password: string): Promise<void> {
    const limited = this.rateLimit.consume(`account:delete:${userId}`, 5, 15 * 60 * 1000);
    if (!limited.allowed) throw AppError.rateLimited(limited.retryAfterSeconds);

    const [user] = await this.db.select().from(users).where(eq(users.id, userId)).limit(1);
    if (!user) throw AppError.notFound('Account');
    const ok = await verifyPassword(user.passwordHash, password);
    if (!ok) {
      await this.audit.record(userId, 'account.delete_failed', {});
      throw AppError.invalidCredentials();
    }

    // Deleting the user cascades through every user-owned table (goals,
    // restrictions, sessions, snapshots, events, results, feedback,
    // summaries, devices, tokens, idempotency keys, usage).
    //
    // Policy snapshots are append-only, so the sanctioned cascade opts in for
    // the duration of this transaction only. Verified by the account deletion
    // integration test.
    await this.db.transaction(async (tx) => {
      await tx.execute(sql`set local focusguard.allow_snapshot_delete = 'on'`);
      await tx.delete(users).where(eq(users.id, userId));
    });
    await this.audit.record(null, 'account.deleted', { formerUserId: userId });
  }

  privacy() {
    return {
      collected: [
        'Account email and hashed password',
        'Goals and restriction choices you create',
        'Focus session timing and completion status',
        'Page hostnames, paths, titles and short extracts required for classification',
        'Classifier decisions, confidence and model version',
      ],
      neverCollected: [
        'Screenshots or screen recordings',
        'Keystrokes or passwords',
        'Private messages or full page bodies',
        'Continuous browsing history outside active sessions',
      ],
      retention: {
        activityEventsDays: this.config.ACTIVITY_RETENTION_DAYS,
        classificationCacheDays: this.config.CLASSIFICATION_CACHE_TTL_DAYS,
      },
      notes: [
        'Technical implementation is not a legal certification. Ghana Data Protection Act and GDPR review is required before public launch.',
        'You can export or delete your data at any time from Settings.',
      ],
    };
  }
}
