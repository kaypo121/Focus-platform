import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  canTransition,
  type ActiveSessionResponse,
  type CompleteSessionRequest,
  type EmergencyExitRequest,
  type EmergencyExitResponse,
  type FocusSession,
  type PrepareSessionRequest,
  type PrepareSessionResponse,
  type SessionHistoryResponse,
  type SessionSummary,
  type StartSessionResponse,
} from '@focusguard/contracts';
import { parsePolicy, randomNonce, releasePayloadSchema, type SessionPolicy } from '@focusguard/policy-schema';
import { CONFIG, type AppConfig } from '../../config/env';
import { AppError } from '../../common/app-error';
import { AuditService } from '../../common/audit.service';
import { DevicesService } from '../devices/devices.service';
import { GoalsService } from '../goals/goals.service';
import { RestrictionsService } from '../restrictions/restrictions.service';
import { SummariesService } from '../summaries/summaries.service';
import { PolicyBuilderService } from './policy-builder.service';
import { PolicySignerService } from './policy-signer.service';
import { SessionsRepository } from './sessions.repository';
import type { FocusSession as FocusSessionRow } from '../../db/schema';

const PREPARE_TTL_MS = 30 * 60 * 1000;
const COMPLETION_TOLERANCE_MS = 5_000;
const RELEASE_VALIDITY_MS = 10 * 60 * 1000;

@Injectable()
export class SessionsService {
  private readonly logger = new Logger('SessionsService');

  constructor(
    @Inject(CONFIG) private readonly config: AppConfig,
    @Inject(SessionsRepository) private readonly repo: SessionsRepository,
    @Inject(GoalsService) private readonly goals: GoalsService,
    @Inject(RestrictionsService) private readonly restrictions: RestrictionsService,
    @Inject(DevicesService) private readonly devices: DevicesService,
    @Inject(PolicyBuilderService) private readonly builder: PolicyBuilderService,
    @Inject(PolicySignerService) private readonly signer: PolicySignerService,
    @Inject(SummariesService) private readonly summaries: SummariesService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  async prepare(userId: string, input: PrepareSessionRequest): Promise<PrepareSessionResponse> {
    const active = await this.repo.findActive(userId);
    if (active) throw new AppError('CONFLICT', 'A focus session is already active.', 409);

    await this.devices.assertOwned(userId, input.deviceId);
    const rules = await this.restrictions.resolveForSession(userId, input.restrictionIds);

    const goal = input.goalId ? await this.goals.assertOwned(userId, input.goalId) : null;
    const activity = input.activity
      ? {
          type: input.activity.type,
          title: input.activity.title.trim(),
          description: (input.activity.description ?? '').trim(),
        }
      : null;
    if (!goal && !activity) {
      throw new AppError('VALIDATION_ERROR', 'Select an activity or goal before starting a session.', 400);
    }

    const contextTitle = activity?.title ?? goal!.title;
    const contextDescription =
      activity?.description || goal?.description || `Stay focused on ${contextTitle}.`;

    const now = new Date();
    const expectedEnd = new Date(now.getTime() + input.durationMinutes * 60_000);
    const session = await this.repo.create({
      userId,
      goalId: goal?.id ?? null,
      goalTitle: contextTitle,
      activityType: activity?.type ?? null,
      activityTitle: activity?.title ?? null,
      activityDescription: activity?.description ?? null,
      deviceId: input.deviceId,
      strictness: input.strictness,
      durationMinutes: input.durationMinutes,
      restrictionIds: input.restrictionIds,
    });

    await this.audit.record(userId, 'session.prepared', {
      sessionId: session.id,
      strictness: input.strictness,
      durationMinutes: input.durationMinutes,
      restrictions: rules.length,
      activityType: activity?.type ?? null,
      hasGoal: Boolean(goal),
    });

    return {
      session: toSession(session),
      preview: {
        goalTitle: contextTitle,
        goalDescription: contextDescription,
        ...(activity ? { activityType: activity.type, activityTitle: activity.title, activityDescription: activity.description } : {}),
        durationMinutes: input.durationMinutes,
        startAt: now.toISOString(),
        expectedEndAt: expectedEnd.toISOString(),
        strictness: input.strictness,
        restrictions: rules.map((rule) => ({
          kind: rule.kind === 'category' ? ('category' as const) : ('domain' as const),
          value: rule.value,
          label: rule.value,
        })),
        warnings: strictWarnings(input.strictness),
      },
      serverTime: now.toISOString(),
    };
  }

  async start(userId: string, sessionId: string): Promise<StartSessionResponse> {
    const session = await this.repo.findForUser(userId, sessionId);
    if (!session) throw AppError.notFound('Session');

    // Idempotent restart: return the already committed policy instead of
    // creating a second snapshot.
    if (session.status === 'active') {
      const snapshot = await this.repo.latestSnapshot(sessionId);
      if (!snapshot) throw new AppError('SESSION_STATE_INVALID', 'Active session has no signed policy.', 500);
      return {
        session: toSession(session),
        policy: snapshot.policyJson as Record<string, unknown>,
        signature: snapshot.signature,
        keyId: snapshot.keyId,
        serverTime: new Date().toISOString(),
      };
    }

    if (session.status !== 'configuring' && session.status !== 'ready') {
      throw AppError.sessionState(`Session cannot be started from status ${session.status}.`);
    }
    if (Date.now() - session.createdAt.getTime() > PREPARE_TTL_MS) {
      throw new AppError('SESSION_EXPIRED', 'This prepared session expired. Prepare a new session.', 409);
    }

    const goal = session.goalId ? await this.goals.assertOwned(userId, session.goalId) : null;
    const activityTitle = session.activityTitle ?? session.goalTitle;
    const activityDescription = session.activityDescription ?? goal?.description ?? '';
    const activity = session.activityType
      ? { type: session.activityType, title: activityTitle, description: activityDescription }
      : undefined;
    if (!goal && !activity) throw AppError.sessionState('Session has no activity or goal context.');

    const restrictionIds = (session.restrictionIds as string[]) ?? [];
    const rules = await this.restrictions.resolveForSession(userId, restrictionIds);

    const now = new Date();
    const end = new Date(now.getTime() + session.durationMinutes * 60_000);
    const policy = this.builder.build({
      sessionId: session.id,
      userId,
      deviceId: session.deviceId!,
      goal: {
        id: goal?.id ?? session.id,
        title: activityTitle,
        description: activityDescription || goal?.description || `Stay focused on ${activityTitle}.`,
      },
      ...(activity ? { activity } : {}),
      startAt: now,
      endAt: end,
      strictness: session.strictness as 'normal' | 'strict',
      policyVersion: 1,
      restrictions: rules,
    });
    const signed = this.signer.signPolicy(policy);

    const started = await this.repo.startWithPolicy(
      session.id,
      ['configuring', 'ready'],
      { startAt: now, scheduledEndAt: end, deviceId: session.deviceId! },
      { version: 1, policyJson: policy, signature: signed.signature, keyId: signed.keyId },
    );
    if (!started) {
      // Someone else started or cancelled it between read and write.
      const current = await this.repo.findForUser(userId, sessionId);
      if (current?.status === 'active') return this.start(userId, sessionId);
      throw AppError.sessionState('Session state changed before it could be started.');
    }

    await this.audit.record(userId, 'session.started', {
      sessionId: session.id,
      strictness: session.strictness,
      endAt: end.toISOString(),
    });

    return {
      session: toSession(started),
      policy: policy as unknown as Record<string, unknown>,
      signature: signed.signature,
      keyId: signed.keyId,
      serverTime: now.toISOString(),
    };
  }

  async active(userId: string, deviceId?: string): Promise<ActiveSessionResponse> {
    await this.finalizeExpired(userId);
    const session = await this.repo.findActive(userId, deviceId);
    const now = new Date().toISOString();
    if (!session) return { session: null, policy: null, signature: null, keyId: null, serverTime: now };
    const snapshot = await this.repo.latestSnapshot(session.id);
    return {
      session: toSession(session),
      policy: (snapshot?.policyJson as Record<string, unknown>) ?? null,
      signature: snapshot?.signature ?? null,
      keyId: snapshot?.keyId ?? null,
      serverTime: now,
    };
  }

  /**
   * Server-authoritative completion. A client cannot end a session early by
   * reporting an earlier time: the server clock decides.
   */
  async complete(userId: string, sessionId: string, input: CompleteSessionRequest): Promise<FocusSession> {
    const session = await this.repo.findForUser(userId, sessionId);
    if (!session) throw AppError.notFound('Session');
    if (session.status === 'completed' || session.status === 'unlocked') return toSession(session);
    if (session.status !== 'active') {
      throw AppError.sessionState(`Session cannot be completed from status ${session.status}.`);
    }
    if (session.deviceId && session.deviceId !== input.deviceId) {
      throw AppError.forbidden('This session is bound to a different device.');
    }

    const now = new Date();
    if (!session.scheduledEndAt) throw AppError.sessionState('Session has no committed end time.');
    if (now.getTime() + COMPLETION_TOLERANCE_MS < session.scheduledEndAt.getTime()) {
      throw AppError.sessionState('The committed end time has not been reached.');
    }

    const completed = await this.repo.transition(sessionId, ['active'], 'completed', {
      actualEndAt: now,
      completedReason: 'elapsed',
    });
    if (!completed) throw AppError.sessionState('Session state changed before it could be completed.');

    await this.summaries.recompute(sessionId, 'completed');
    await this.audit.record(userId, 'session.completed', { sessionId, reason: 'elapsed' });
    return toSession(completed);
  }

  async emergencyExit(
    userId: string,
    sessionId: string,
    input: EmergencyExitRequest,
  ): Promise<EmergencyExitResponse> {
    const session = await this.repo.findForUser(userId, sessionId);
    if (!session) throw AppError.notFound('Session');
    if (session.deviceId !== input.deviceId) {
      throw AppError.forbidden('This session is bound to a different device.');
    }
    if (session.status === 'unlocked') {
      const existing = await this.repo.findEmergencyRelease(sessionId);
      if (existing?.signature && existing.payload) {
        const payload = releasePayloadSchema.parse(existing.payload);
        return {
          cooldownSeconds: this.config.EMERGENCY_COOLDOWN_SECONDS,
          availableAt: existing.availableAt.toISOString(),
          status: 'released',
          release: {
            payload,
            signature: existing.signature,
            keyId: existing.keyId ?? this.signer.currentKeyId,
          },
          session: toSession(session),
        };
      }
      throw AppError.sessionState('Session is already unlocked.');
    }
    if (session.status !== 'active') {
      throw AppError.sessionState(`Emergency release is not available from status ${session.status}.`);
    }
    await this.devices.assertOwned(userId, input.deviceId);

    const now = new Date();
    let release = await this.repo.findEmergencyRelease(sessionId);
    if (!release) {
      const availableAt = new Date(now.getTime() + this.config.EMERGENCY_COOLDOWN_SECONDS * 1000);
      release = await this.repo.createEmergencyRelease({
        sessionId,
        userId,
        deviceId: input.deviceId,
        reasonCategory: input.reasonCategory,
        reason: input.reason,
        availableAt,
      });
      await this.audit.record(userId, 'session.emergency_requested', {
        sessionId,
        reasonCategory: input.reasonCategory,
        availableAt: availableAt.toISOString(),
      });
    }

    if (now.getTime() < release.availableAt.getTime()) {
      return {
        cooldownSeconds: Math.ceil((release.availableAt.getTime() - now.getTime()) / 1000),
        availableAt: release.availableAt.toISOString(),
        status: 'cooldown',
        release: null,
        session: toSession(session),
      };
    }

    const payload = {
      kind: 'emergency_release' as const,
      releaseId: release.id,
      sessionId,
      userId,
      deviceId: input.deviceId,
      issuedAt: now.toISOString(),
      notBefore: release.availableAt.toISOString(),
      expiresAt: new Date(now.getTime() + RELEASE_VALIDITY_MS).toISOString(),
      keyId: this.signer.currentKeyId,
      nonce: randomNonce(16),
    };
    const signed = this.signer.signRelease(payload);

    const unlocked = await this.repo.transition(sessionId, ['active'], 'unlocked', {
      actualEndAt: now,
      completedReason: 'emergency_release',
      emergencyReleased: true,
    });
    if (!unlocked) throw AppError.sessionState('Session state changed before the release was issued.');

    await this.repo.markEmergencyReleased(release.id, {
      releasedAt: now,
      keyId: signed.keyId,
      signature: signed.signature,
      payload,
    });
    await this.summaries.recompute(sessionId, 'unlocked');
    await this.audit.record(userId, 'session.emergency_released', {
      sessionId,
      reasonCategory: input.reasonCategory,
    });

    return {
      cooldownSeconds: 0,
      availableAt: release.availableAt.toISOString(),
      status: 'released',
      release: { payload, signature: signed.signature, keyId: signed.keyId },
      session: toSession(unlocked),
    };
  }

  async get(userId: string, sessionId: string): Promise<FocusSession> {
    await this.finalizeExpired(userId);
    const session = await this.repo.findForUser(userId, sessionId);
    if (!session) throw AppError.notFound('Session');
    return toSession(session);
  }

  async history(userId: string, limit = 20, cursor?: string): Promise<SessionHistoryResponse> {
    const decoded = cursor ? decodeCursor(cursor) : undefined;
    const rows = await this.repo.history(userId, Math.min(limit, 50) + 1, decoded);
    const hasMore = rows.length > limit;
    const page = rows.slice(0, limit);
    const items = await Promise.all(
      page.map(async (session) => {
        const summary = await this.summaries.get(session.id);
        return {
          id: session.id,
          goalTitle: session.goalTitle,
          status: session.status,
          strictness: session.strictness,
          durationMinutes: session.durationMinutes,
          startedAt: session.startAt?.toISOString() ?? null,
          endedAt: session.actualEndAt?.toISOString() ?? null,
          focusedSeconds: summary?.focusedSeconds ?? 0,
          blocks: summary?.blocks ?? 0,
          overrides: summary?.overrides ?? 0,
          completionStatus:
            summary?.completionStatus ?? (session.status === 'active' ? 'in_progress' : 'incomplete'),
        };
      }),
    );
    const last = page[page.length - 1];
    return {
      items,
      nextCursor: hasMore && last ? encodeCursor(last.createdAt, last.id) : null,
      weeklyTotals: await this.weeklyTotals(userId),
    };
  }

  async summary(userId: string, sessionId: string): Promise<SessionSummary> {
    const session = await this.repo.findForUser(userId, sessionId);
    if (!session) throw AppError.notFound('Session');
    const summary = (await this.summaries.get(sessionId)) ?? (await this.summaries.recompute(sessionId));
    const release = await this.summaries.latestEmergencyRelease(sessionId);
    const topBlocked = await this.topBlockedDomains(sessionId);
    return {
      sessionId,
      goalTitle: session.goalTitle,
      focusedSeconds: summary?.focusedSeconds ?? 0,
      blocks: summary?.blocks ?? 0,
      overrides: summary?.overrides ?? 0,
      uncertain: summary?.uncertain ?? 0,
      completionStatus:
        session.status === 'unlocked' ? 'unlocked' : session.status === 'completed' ? 'completed' : 'incomplete',
      emergencyRelease:
        release && release.releasedAt
          ? {
              reasonCategory: release.reasonCategory,
              releasedAt: release.releasedAt.toISOString(),
              cooldownSeconds: Math.round(
                (release.availableAt.getTime() - release.requestedAt.getTime()) / 1000,
              ),
            }
          : null,
      behavioural: { decisions: summary?.decisions ?? 0, topBlockedDomains: topBlocked },
      createdAt: new Date().toISOString(),
    };
  }

  /** Used by classification and event ingestion to authorise an active session. */
  async assertActive(userId: string, sessionId: string, deviceId: string) {
    const session = await this.repo.findForUser(userId, sessionId);
    if (!session) throw AppError.notFound('Session');
    if (session.status !== 'active') {
      throw new AppError('SESSION_NOT_ACTIVE', 'This focus session is not active.', 409);
    }
    if (session.deviceId !== deviceId) {
      throw AppError.forbidden('This session is bound to a different device.');
    }
    const snapshot = await this.repo.latestSnapshot(sessionId);
    if (!snapshot) throw new AppError('SESSION_STATE_INVALID', 'Active session has no signed policy.', 500);
    const policy = parsePolicy(snapshot.policyJson);
    if (!policy) throw new AppError('SESSION_STATE_INVALID', 'Stored policy failed validation.', 500);
    return { session, policy: policy as SessionPolicy, snapshot };
  }

  private async finalizeExpired(userId: string): Promise<void> {
    const expired = await this.repo.findExpiredActive(userId, new Date());
    for (const session of expired) {
      const ended = await this.repo.transition(session.id, ['active'], 'completed', {
        actualEndAt: session.scheduledEndAt ?? new Date(),
        completedReason: 'elapsed',
      });
      if (!ended) continue;
      await this.summaries.recompute(session.id, 'completed');
      await this.audit.record(userId, 'session.auto_completed', { sessionId: session.id });
      this.logger.log(JSON.stringify({ event: 'session_auto_completed', sessionId: session.id }));
    }
  }

  private async topBlockedDomains(sessionId: string): Promise<Array<{ domain: string; count: number }>> {
    return this.summaries.topBlockedDomains(sessionId);
  }

  private async weeklyTotals(userId: string): Promise<Array<{ weekStart: string; focusedSeconds: number; sessions: number }>> {
    const rows = await this.repo.history(userId, 200);
    const byWeek = new Map<string, { focusedSeconds: number; sessions: number }>();
    for (const row of rows) {
      if (!row.startAt) continue;
      const weekStart = startOfIsoWeek(row.startAt);
      const key = weekStart.toISOString();
      const entry = byWeek.get(key) ?? { focusedSeconds: 0, sessions: 0 };
      entry.sessions += 1;
      entry.focusedSeconds += computeFocused(row);
      byWeek.set(key, entry);
    }
    return [...byWeek.entries()]
      .sort((a, b) => (a[0] < b[0] ? 1 : -1))
      .slice(0, 8)
      .map(([weekStart, value]) => ({ weekStart, ...value }));
  }
}

function computeFocused(row: FocusSessionRow): number {
  if (!row.startAt) return 0;
  const end = row.actualEndAt ?? row.scheduledEndAt;
  if (!end) return 0;
  return Math.max(0, Math.floor((end.getTime() - row.startAt.getTime()) / 1000));
}

export function startOfIsoWeek(date: Date): Date {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() - (day - 1));
  d.setUTCHours(0, 0, 0, 0);
  return d;
}

function encodeCursor(createdAt: Date, id: string): string {
  return Buffer.from(`${createdAt.toISOString()}|${id}`).toString('base64url');
}

function decodeCursor(cursor: string): { createdAt: Date; id: string } | undefined {
  try {
    const [iso, id] = Buffer.from(cursor, 'base64url').toString('utf8').split('|');
    if (!iso || !id) return undefined;
    const createdAt = new Date(iso);
    if (Number.isNaN(createdAt.getTime())) return undefined;
    return { createdAt, id };
  } catch {
    return undefined;
  }
}

function strictWarnings(strictness: 'normal' | 'strict'): string[] {
  if (strictness === 'normal') {
    return ['Normal mode still blocks your manual restrictions until the session ends.'];
  }
  return [
    'Strict mode cannot be paused, shortened, or edited once committed.',
    'The only early exit is an emergency release with a stated reason and a cooldown.',
    'Closing the browser does not end the session; the committed end time is controlled by the server.',
  ];
}

export function toSession(row: FocusSessionRow): FocusSession {
  return {
    id: row.id,
    goalId: row.goalId ?? null,
    goalTitle: row.goalTitle,
    activityType: (row.activityType as FocusSession['activityType']) ?? null,
    activityTitle: row.activityTitle ?? null,
    activityDescription: row.activityDescription ?? null,
    deviceId: row.deviceId,
    status: row.status as FocusSession['status'],
    strictness: row.strictness as FocusSession['strictness'],
    durationMinutes: row.durationMinutes,
    startAt: row.startAt?.toISOString() ?? null,
    scheduledEndAt: row.scheduledEndAt?.toISOString() ?? null,
    actualEndAt: row.actualEndAt?.toISOString() ?? null,
    completedReason: (row.completedReason as FocusSession['completedReason']) ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

