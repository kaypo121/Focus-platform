import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import {
  INVALID_PAGE_IDENTITY,
  domainMatches,
  domainsForCategory,
  isRestrictionCategory,
  normalizeHostname,
  normalizePageIdentity,
  planBreaks,
} from '@focusguard/contracts';
import type {
  ActiveSessionResponse,
  CompleteSessionRequest,
  CompletionMode,
  BreakPlan,
  EmergencyExitRequest,
  PrepareSessionRequest,
  PrepareSessionResponse,
  SessionHistoryResponse,
  StartSessionResponse,
} from '@focusguard/contracts';
import { randomNonce, type ReleasePayload, type SessionPolicy } from '@focusguard/policy-schema';
import { AppError } from '../../common/app-error';
import { AuditService } from '../../common/audit.service';
import { CONFIG, type AppConfig } from '../../config/env';
import type { FocusSession } from '../../db/schema';
import { DevicesService } from '../devices/devices.service';
import { GoalsService } from '../goals/goals.service';
import { RestrictionsService } from '../restrictions/restrictions.service';
import { SummariesService } from '../summaries/summaries.service';
import { PolicyBuilderService } from './policy-builder.service';
import { PolicySignerService } from './policy-signer.service';
import { SessionsRepository } from './sessions.repository';

/**
 * Session orchestrator — owns the full lifecycle including state machine,
 * signed policy generation, and emergency releases.
 */
@Injectable()
export class SessionsService {
  constructor(
    @Inject(CONFIG) private readonly config: AppConfig,
    @Inject(SessionsRepository) private readonly repo: SessionsRepository,
    @Inject(GoalsService) private readonly goals: GoalsService,
    @Inject(DevicesService) private readonly devices: DevicesService,
    @Inject(RestrictionsService) private readonly restrictions: RestrictionsService,
    @Inject(PolicyBuilderService) private readonly builder: PolicyBuilderService,
    @Inject(PolicySignerService) private readonly signer: PolicySignerService,
    @Inject(SummariesService) private readonly summaries: SummariesService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  /**
   * Prepare a session: create the row, fetch references, preview the policy.
   * Not committed yet — the user reviews the preview before clicking Start.
   */
  async prepare(userId: string, input: PrepareSessionRequest): Promise<PrepareSessionResponse> {
    // The request requires either a goalId or an activity (enforced by the
    // contracts schema superRefine). Check goal ownership if provided.
    if (input.goalId) {
      await this.goals.assertOwned(userId, input.goalId);
    }

    // Check device belongs to this user.
    await this.devices.assertOwned(userId, input.deviceId);

    // Restriction rules are user-scoped.
    const restrictionRules = input.restrictionIds.length > 0
      ? await this.restrictions.resolveForSession(userId, input.restrictionIds)
      : [];

    // An active session whose committed end time has passed is finalized
    // first, so returning after expiry does not look like a duplicate session.
    await this.finalizeExpired(userId);
    // Reject while a still-running active session exists.
    const existing = await this.repo.findActive(userId);
    if (existing) {
      throw AppError.conflict('You already have an active session. Complete it before starting a new one.');
    }

    // Derive goal fields for the session row.
    let goalTitle = input.activity?.title ?? 'Focus session';
    let goalDescription = input.activity?.description ?? '';
    if (input.goalId) {
      const goal = await this.goals.get(userId, input.goalId);
      goalTitle = goal.title;
      goalDescription = goal.description ?? '';
    }

    const completionMode = input.completionMode;
    const maxDurationMinutes = completionMode === 'fixed_duration' ? null : input.maxDurationMinutes ?? null;

    // Session-scoped blocks and learning-resource allows share the existing
    // extraRestrictions JSON column (no schema change); `effect` distinguishes
    // them. Allow entries become sessionRules in the signed policy.
    const allowedResources = new Map<string, { kind: 'domain' | 'page'; value: string; label: string }>();
    const addAllowResource = (raw: { value: string; label?: string }) => {
      const normalized = normalizeLearningResource(raw);
      allowedResources.set(`${normalized.kind}:${normalized.value}`, normalized);
    };
    for (const rule of input.extraRestrictions) {
      if (rule.effect !== 'allow') continue;
      addAllowResource({
        value: rule.kind === 'page' ? `https://${rule.value.replace(/^https?:\/\//i, '')}` : rule.value,
        label: rule.label,
      });
    }
    for (const resource of input.learningResources) addAllowResource(resource);

    const extraBlocks = input.extraRestrictions.filter((rule) => rule.effect !== 'allow');
    const storedExtraRules: StoredSessionRule[] = [
      ...extraBlocks.map((rule) => ({
        kind: rule.kind as 'domain' | 'category',
        value: rule.value,
        label: rule.label,
        source: rule.source,
        effect: 'block' as const,
      })),
      ...[...allowedResources.values()].map((resource) => ({
        kind: resource.kind,
        value: resource.value,
        label: resource.label,
        source: 'manual' as const,
        effect: 'allow' as const,
      })),
    ];

    const session = await this.repo.create({
      userId,
      goalId: input.goalId ?? null,
      goalTitle,
      activityType: input.activity?.type ?? null,
      activityTitle: input.activity?.title ?? null,
      activityDescription: input.activity?.description ?? null,
      deviceId: input.deviceId,
      taskPlanId: null,
      strictness: input.strictness,
      durationMinutes: input.durationMinutes,
      completionMode,
      maxDurationMinutes,
      extraRestrictions: storedExtraRules,
      breakPlan: input.breakPlan ?? null,
      restrictionIds: restrictionRules.map((r) => r.id),
    });

    const warnings: string[] = [];
    if (restrictionRules.length === 0 && extraBlocks.length === 0) {
      warnings.push('No manual restrictions selected. The AI classifier will decide what to block.');
    }
    if (input.strictness === 'strict') {
      warnings.push('Strict mode prevents pausing, shortening, or ending early without an emergency release.');
    }
    if (completionMode !== 'fixed_duration') {
      warnings.push(
        `Task-completion session: it ends when you report the objective done, and is force-ended at the maximum of ${maxDurationMinutes} minutes.`,
      );
    }
    const plannedBreaks = input.breakPlan
      ? planBreaks(new Date(), new Date(Date.now() + (maxDurationMinutes ?? input.durationMinutes) * 60_000), input.breakPlan).length
      : 0;
    if (plannedBreaks > 0) {
      warnings.push(
        `${plannedBreaks} planned ${plannedBreaks === 1 ? 'break' : 'breaks'} of ${input.breakPlan!.breakMinutes} minutes are built in. Your blocked sites open during them and close again by themselves.`,
      );
    }
    const extraRestrictionLabels = extraBlocks.map((r) => r.label || r.value);
    if (extraRestrictionLabels.length > 0) {
      warnings.push(
        `${extraRestrictionLabels.length} session-scoped restriction(s) apply until this session ends, then are removed automatically.`,
      );
    }
    const normalizedResources = [...allowedResources.values()];
    if (normalizedResources.length > 0) {
      warnings.push(
        `${normalizedResources.length} learning resource(s) are allowed for this session only. Manual blocks still take priority.`,
      );
      const manualDomains = [
        ...restrictionRules.flatMap((r) =>
          r.kind === 'category' && isRestrictionCategory(r.value) ? domainsForCategory(r.value) : [r.value],
        ),
        ...extraBlocks.flatMap((r) =>
          r.kind === 'category' && isRestrictionCategory(r.value) ? domainsForCategory(r.value) : [r.value],
        ),
      ];
      const conflicts = normalizedResources.filter((resource) => {
        const host = resource.value.split('/')[0] ?? resource.value;
        return manualDomains.some((domain) => domainMatches(host, domain));
      });
      if (conflicts.length > 0) {
        warnings.push(
          `Manual restrictions still apply to ${conflicts.map((r) => r.label).join(', ')}: manual blocks always win over learning resources, so conflicting entries are left out of the session allowlist.`,
        );
      }
    }

    const now = new Date();
    const expectedEnd = new Date(now.getTime() + input.durationMinutes * 60 * 1000);

    await this.audit.record(userId, 'session.prepared', { sessionId: session.id });

    const previewRestrictions = [
      ...restrictionRules.map((r) => ({ kind: r.kind as 'domain' | 'category', value: r.value, label: r.value })),
      ...extraBlocks.map((r) => ({ kind: r.kind as 'domain' | 'category', value: r.value, label: r.label || r.value })),
    ];

    return {
      session: toSessionDto(session),
      preview: {
        goalTitle,
        goalDescription,
        ...(input.activity ? { activityType: input.activity.type, activityTitle: input.activity.title, activityDescription: input.activity.description } : {}),
        durationMinutes: input.durationMinutes,
        startAt: now.toISOString(),
        expectedEndAt: expectedEnd.toISOString(),
        strictness: input.strictness,
        restrictions: previewRestrictions,
        learningResources: normalizedResources,
        warnings,
      },
      serverTime: now.toISOString(),
    };
  }

  /**
   * Start: commit the session, sign the policy, store the snapshot atomically.
   * Idempotent — starting an already-active session returns the same policy.
   */
  async start(userId: string, sessionId: string): Promise<StartSessionResponse> {
    const session = await this.repo.findForUser(userId, sessionId);
    if (!session) throw AppError.notFound('Session');

    if (session.status === 'active') {
      const snapshot = await this.repo.latestSnapshot(sessionId);
      if (!snapshot) throw AppError.sessionState('Active session has no policy snapshot.');
      const now = new Date();
      return {
        session: toSessionDto(session),
        policy: snapshot.policyJson as Record<string, unknown>,
        signature: snapshot.signature,
        keyId: snapshot.keyId,
        serverTime: now.toISOString(),
      };
    }

    if (session.status !== 'configuring') {
      throw AppError.sessionState(`Session cannot be started from status "${session.status}".`);
    }

    const goal = session.goalId ? await this.goals.assertOwned(userId, session.goalId) : null;
    await this.devices.assertOwned(userId, session.deviceId!);

    const restrictionIds = Array.isArray(session.restrictionIds) ? session.restrictionIds as string[] : [];
    const restrictionRules = restrictionIds.length > 0
      ? await this.restrictions.resolveForSession(userId, restrictionIds)
      : [];
    const storedExtraRules = Array.isArray(session.extraRestrictions)
      ? (session.extraRestrictions as StoredSessionRule[])
      : [];
    // Older rows have no `effect`; they are blocks by default.
    const extraRestrictions = storedExtraRules.filter(
      (rule): rule is StoredSessionRule & { kind: 'domain' | 'category' } =>
        rule.effect !== 'allow' && (rule.kind === 'domain' || rule.kind === 'category'),
    );
    const learningResources = storedExtraRules
      .filter((rule) => rule.effect === 'allow' && (rule.kind === 'domain' || rule.kind === 'page'))
      .map((rule) => ({ kind: rule.kind as 'domain' | 'page', value: rule.value, label: rule.label }));

    const startAt = new Date();
    // For task-completion modes the committed end time is the hard cap, so the
    // policy cannot outlive the maximum the user agreed to.
    const hardCapMinutes = session.maxDurationMinutes ?? session.durationMinutes;
    const endAt = new Date(startAt.getTime() + hardCapMinutes * 60 * 1000);

    const policy = this.builder.build({
      sessionId: session.id,
      userId,
      deviceId: session.deviceId!,
      goal: goal
        ? { id: goal.id, title: goal.title, description: goal.description ?? '' }
        : { id: session.goalId ?? session.id, title: session.goalTitle, description: '' },
      activity: session.activityType
        ? { type: session.activityType, title: session.activityTitle ?? '', description: session.activityDescription ?? '' }
        : undefined,
      startAt,
      endAt,
      strictness: session.strictness as 'normal' | 'strict',
      policyVersion: 1,
      breakPlan: (session.breakPlan as BreakPlan | null) ?? null,
      restrictions: restrictionRules,
      extraRestrictions,
      learningResources,
    });

    const envelope = this.signer.signPolicy(policy);

    const updated = await this.repo.startWithPolicy(
      sessionId,
      ['configuring'],
      { startAt, scheduledEndAt: endAt, deviceId: session.deviceId! },
      { version: 1, policyJson: policy, signature: envelope.signature, keyId: envelope.keyId },
    );
    if (!updated) throw AppError.sessionState('Session could not be started (concurrent modification).');

    await this.repo.upsertSessionDevice({
      sessionId: updated.id,
      deviceId: updated.deviceId!,
      userId,
      policyVersion: 1,
      state: 'pending',
      enforcementStatus: 'unknown',
    });

    await this.audit.record(userId, 'session.started', { sessionId: updated.id });
    const now = new Date();

    return {
      session: toSessionDto(updated),
      policy: policy as unknown as Record<string, unknown>,
      signature: envelope.signature,
      keyId: envelope.keyId,
      serverTime: now.toISOString(),
    };
  }

  /**
   * Active session for a user (optionally filtered by device).
   * Auto-finalises expired sessions first.
   */
  async active(userId: string, deviceId?: string): Promise<ActiveSessionResponse> {
    await this.finalizeExpired(userId);

    const session = await this.repo.findActive(userId, deviceId);
    const now = new Date();
    if (!session) {
      return { session: null, policy: null, signature: null, keyId: null, serverTime: now.toISOString() };
    }

    const snapshot = await this.repo.latestSnapshot(session.id);
    if (!snapshot) {
      return { session: toSessionDto(session), policy: null, signature: null, keyId: null, serverTime: now.toISOString() };
    }

    return {
      session: toSessionDto(session),
      policy: snapshot.policyJson as Record<string, unknown>,
      signature: snapshot.signature,
      keyId: snapshot.keyId,
      serverTime: now.toISOString(),
    };
  }

  async get(userId: string, sessionId: string): Promise<FocusSession> {
    // Refreshing or reopening a session page after its committed end time must
    // reflect the finalized server state, not leave the row showing as active.
    await this.finalizeExpired(userId);
    const session = await this.repo.findForUser(userId, sessionId);
    if (!session) throw AppError.notFound('Session');
    return session;
  }

  /**
   * Assert that a session is active and return session + policy (used by classifier).
   */
  async assertActive(
    userId: string,
    sessionId: string,
    deviceId: string,
  ): Promise<{ session: FocusSession; policy: SessionPolicy }> {
    const session = await this.repo.findForUser(userId, sessionId);
    if (!session) throw AppError.notFound('Session');
    if (session.status !== 'active') throw AppError.sessionState(`Session is not active (status: ${session.status}).`);

    const hasDevice = await this.repo.sessionHasDevice(sessionId, deviceId);
    if (!hasDevice) throw AppError.forbidden('Device is not enrolled in this session.');

    const snapshot = await this.repo.latestSnapshot(sessionId);
    if (!snapshot) throw AppError.sessionState('Active session has no policy snapshot.');

    return { session, policy: snapshot.policyJson as SessionPolicy };
  }

  async acknowledge(
    userId: string,
    sessionId: string,
    body: { deviceId: string; policyVersion: number; enforcementStatus: string },
  ) {
    const session = await this.repo.findForUser(userId, sessionId);
    if (!session) throw AppError.notFound('Session');
    await this.devices.assertOwned(userId, body.deviceId);

    const acked = await this.repo.ackSessionDevice(sessionId, body.deviceId, body.policyVersion, body.enforcementStatus);
    if (!acked) throw AppError.notFound('Session device');

    return { acknowledged: true, sessionDevice: acked };
  }

  async sessionDevices(userId: string, sessionId: string) {
    const session = await this.repo.findForUser(userId, sessionId);
    if (!session) throw AppError.notFound('Session');
    const deviceRows = await this.repo.listSessionDevices(sessionId);
    return { sessionId, devices: deviceRows };
  }

  async summary(userId: string, sessionId: string) {
    await this.finalizeExpired(userId);
    const session = await this.repo.findForUser(userId, sessionId);
    if (!session) throw AppError.notFound('Session');

    const existing = (await this.summaries.get(sessionId)) ?? (await this.summaries.recompute(sessionId));
    if (!existing) throw AppError.notFound('Session summary');

    const topBlockedDomains = await this.summaries.topBlockedDomains(sessionId);
    const emergency = await this.summaries.latestEmergencyRelease(sessionId);
    const emergencyRelease = emergency?.releasedAt
      ? {
          reasonCategory: emergency.reasonCategory,
          releasedAt: emergency.releasedAt.toISOString(),
          cooldownSeconds: Math.max(
            0,
            Math.floor((emergency.availableAt.getTime() - emergency.requestedAt.getTime()) / 1000),
          ),
        }
      : null;

    return {
      sessionId,
      goalTitle: session.goalTitle,
      focusedSeconds: existing.focusedSeconds,
      blocks: existing.blocks,
      overrides: existing.overrides,
      uncertain: existing.uncertain,
      completionStatus: existing.completionStatus as 'completed' | 'unlocked' | 'incomplete',
      emergencyRelease,
      behavioural: {
        decisions: existing.decisions,
        topBlockedDomains,
      },
      overrideLog: await this.summaries.overrideLog(sessionId),
      createdAt: session.createdAt.toISOString(),
    };
  }

  async complete(userId: string, sessionId: string, _body: CompleteSessionRequest) {
    const session = await this.repo.findForUser(userId, sessionId);
    if (!session) throw AppError.notFound('Session');
    if (session.status !== 'active') throw AppError.sessionState(`Session is not active (status: ${session.status}).`);

    const now = new Date();
    // Server clock decides when completion is allowed; the client cannot end a
    // fixed session early or a task session before its condition is met.
    this.assertCompletionAllowed(session, now);

    const reason = (session.completionMode ?? 'fixed_duration') === 'fixed_duration' ? 'elapsed' : 'task_completed';
    const updated = await this.repo.transition(sessionId, ['active'], 'completed', {
      actualEndAt: now,
      completedReason: reason,
    });
    if (!updated) throw AppError.sessionState('Session could not be completed.');

    await this.summaries.recompute(sessionId, 'completed');
    await this.audit.record(userId, 'session.completed', { sessionId });

    return { session: toSessionDto(updated), serverTime: now.toISOString() };
  }

  /**
   * Report the study objective done. For task_completion the session ends
   * immediately; for combined it ends once at least half the committed time
   * has been served, otherwise the report is recorded and the session keeps
   * running until the condition is met or the hard cap is reached.
   */
  async reportTaskCompletion(userId: string, sessionId: string, body: { deviceId: string }) {
    // Respect the committed end time before accepting a late report.
    await this.finalizeExpired(userId);
    const session = await this.repo.findForUser(userId, sessionId);
    if (!session) throw AppError.notFound('Session');
    if (session.status !== 'active') {
      // A retried report after the session already completed is the same
      // outcome, not an error; this makes duplicate requests harmless.
      if (session.status === 'completed' && session.completedReason === 'task_completed') {
        return this.taskCompletionCompletedResult(session, new Date());
      }
      throw AppError.sessionState(`Session is not active (status: ${session.status}).`);
    }

    const mode = (session.completionMode ?? 'fixed_duration') as CompletionMode;
    if (mode === 'fixed_duration') {
      throw AppError.sessionState('This session ends only at its committed end time.');
    }
    await this.devices.assertOwned(userId, body.deviceId);

    const now = new Date();
    const wasReported = Boolean(session.taskCompletedAt);
    let current = session;
    if (!wasReported) {
      const withTask = await this.repo.setTaskCompletedAt(sessionId, now);
      if (!withTask) throw AppError.sessionState('Session could not be updated.');
      current = withTask;
      if (current.status !== 'active') {
        if (current.status === 'completed' && current.completedReason === 'task_completed') {
          return this.taskCompletionCompletedResult(current, now);
        }
        throw AppError.sessionState(`Session is not active (status: ${current.status}).`);
      }
    }

    const eligible = mode === 'task_completion' || this.halfCommittedElapsed(current, now);
    if (!eligible) {
      if (!wasReported) await this.audit.record(userId, 'session.task_reported', { sessionId });
      return {
        completed: false,
        session: toSessionDto(current),
        message: 'Objective recorded. This session ends once at least half the committed time has been served.',
        serverTime: now.toISOString(),
      };
    }

    const updated = await this.repo.transition(sessionId, ['active'], 'completed', {
      actualEndAt: now,
      completedReason: 'task_completed',
    });
    if (!updated) {
      const fresh = await this.repo.findForUser(userId, sessionId);
      if (fresh?.status === 'completed' && fresh.completedReason === 'task_completed') {
        return this.taskCompletionCompletedResult(fresh, now);
      }
      throw AppError.sessionState('Session could not be completed.');
    }

    await this.summaries.recompute(sessionId, 'completed');
    await this.audit.record(userId, 'session.completed', { sessionId, reason: 'task_completed' });

    return this.taskCompletionCompletedResult(updated, now);
  }

  private taskCompletionCompletedResult(session: FocusSession, now: Date) {
    return {
      completed: true,
      session: toSessionDto(session),
      message: 'Objective reported complete. Session ended and restrictions were released.',
      serverTime: now.toISOString(),
    };
  }

  private assertCompletionAllowed(session: FocusSession, now: Date): void {
    const mode = (session.completionMode ?? 'fixed_duration') as CompletionMode;
    if (mode === 'fixed_duration') {
      if (session.scheduledEndAt && now < session.scheduledEndAt) {
        throw AppError.sessionState('Session has not reached its scheduled end time yet.');
      }
      return;
    }
    if (!session.taskCompletedAt) {
      throw AppError.sessionState('Report the objective as done before ending this session.');
    }
    if (mode === 'combined' && !this.halfCommittedElapsed(session, now)) {
      throw AppError.sessionState('Combined sessions require at least half the committed time before they can end.');
    }
  }

  private halfCommittedElapsed(session: FocusSession, now: Date): boolean {
    if (!session.startAt) return true;
    return now.getTime() - session.startAt.getTime() >= (session.durationMinutes * 60_000) / 2;
  }

  async emergencyExit(userId: string, sessionId: string, body: EmergencyExitRequest) {
    const session = await this.repo.findForUser(userId, sessionId);
    if (!session) throw AppError.notFound('Session');
    if (session.status !== 'active') throw AppError.sessionState(`Session is not active (status: ${session.status}).`);
    await this.devices.assertOwned(userId, body.deviceId);

    const existing = await this.repo.findEmergencyRelease(sessionId);
    const now = new Date();

    if (existing?.releasedAt) {
      return {
        cooldownSeconds: 0,
        availableAt: existing.releasedAt.toISOString(),
        status: 'released' as const,
        release: existing.payload ? {
          payload: existing.payload as typeof body & Record<string, unknown>,
          signature: existing.signature!,
          keyId: existing.keyId!,
        } : null,
        session: toSessionDto(session),
      };
    }

    if (existing && now < existing.availableAt) {
      const remaining = Math.max(0, Math.ceil((existing.availableAt.getTime() - now.getTime()) / 1000));
      return {
        cooldownSeconds: remaining,
        availableAt: existing.availableAt.toISOString(),
        status: 'cooldown' as const,
        release: null,
        session: toSessionDto(session),
      };
    }

    if (!existing) {
      const cooldownSeconds = this.config.EMERGENCY_COOLDOWN_SECONDS;
      const availableAt = new Date(now.getTime() + cooldownSeconds * 1000);

      await this.repo.createEmergencyRelease({
        sessionId,
        userId,
        deviceId: body.deviceId,
        reasonCategory: body.reasonCategory,
        reason: body.reason,
        availableAt,
      });

      await this.audit.record(userId, 'session.emergency_requested', { sessionId, reasonCategory: body.reasonCategory });

      if (cooldownSeconds === 0) {
        // Fall through to issue immediately if cooldown is 0.
      } else {
        return {
          cooldownSeconds,
          availableAt: availableAt.toISOString(),
          status: 'cooldown' as const,
          release: null,
          session: toSessionDto(session),
        };
      }
    }

    // Cooldown has elapsed (or is zero): issue the signed release and unlock.
    const releaseRecord = existing ?? await this.repo.findEmergencyRelease(sessionId);
    if (!releaseRecord) throw AppError.sessionState('Emergency release record not found.');

    const issuedAt = new Date();
    const payload: ReleasePayload = {
      kind: 'emergency_release',
      releaseId: randomUUID(),
      sessionId,
      userId,
      deviceId: body.deviceId,
      issuedAt: issuedAt.toISOString(),
      notBefore: releaseRecord.availableAt.toISOString(),
      expiresAt: new Date(issuedAt.getTime() + 300_000).toISOString(), // 5 minutes
      keyId: this.signer.currentKeyId,
      nonce: randomNonce(16),
    };

    const envelope = this.signer.signRelease(payload);

    await this.repo.markEmergencyReleased(releaseRecord.id, {
      releasedAt: issuedAt,
      keyId: envelope.keyId,
      signature: envelope.signature,
      payload,
    });

    const updated = await this.repo.transition(sessionId, ['active'], 'unlocked', {
      actualEndAt: issuedAt,
      completedReason: 'emergency_release',
      emergencyReleased: true,
    });
    if (!updated) throw AppError.sessionState('Session could not be unlocked after release.');

    await this.summaries.recompute(sessionId, 'unlocked');
    await this.audit.record(userId, 'session.emergency_released', { sessionId });

    return {
      cooldownSeconds: 0,
      availableAt: issuedAt.toISOString(),
      status: 'released' as const,
      release: { payload, signature: envelope.signature, keyId: envelope.keyId },
      session: toSessionDto(updated),
    };
  }

  async history(userId: string, limit: number, cursorStr?: string): Promise<SessionHistoryResponse> {
    let cursor: { createdAt: Date; id: string } | undefined;
    if (cursorStr) {
      const parts = cursorStr.split('|');
      const createdAt = parts.length === 2 ? new Date(parts[0]!) : new Date(NaN);
      const id = parts[1] ?? '';
      const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      if (parts.length !== 2 || Number.isNaN(createdAt.getTime()) || !uuidPattern.test(id)) {
        throw AppError.validation('Invalid cursor format.');
      }
      cursor = { createdAt, id };
    }

    const items = await this.repo.history(userId, limit, cursor);
    const nextCursor =
      items.length === limit
        ? `${items[items.length - 1]!.createdAt.toISOString()}|${items[items.length - 1]!.id}`
        : null;

    // Resolve summaries for items that have them.
    const historyItems = await Promise.all(
      items.map(async (s) => {
        const summary = await this.summaries.get(s.id);
        return {
          id: s.id,
          status: s.status,
          goalTitle: s.goalTitle,
          strictness: s.strictness,
          durationMinutes: s.durationMinutes,
          startedAt: s.startAt?.toISOString() ?? null,
          endedAt: s.actualEndAt?.toISOString() ?? null,
          focusedSeconds: summary?.focusedSeconds ?? 0,
          blocks: summary?.blocks ?? 0,
          overrides: summary?.overrides ?? 0,
          completionStatus: s.emergencyReleased ? 'unlocked' : s.status === 'completed' ? 'completed' : s.status,
        };
      }),
    );

    return { items: historyItems, nextCursor, weeklyTotals: [] };
  }

  private async finalizeExpired(userId: string): Promise<void> {
    const now = new Date();
    const expired = await this.repo.findExpiredActive(userId, now);
    for (const s of expired) {
      const updated = await this.repo.transition(s.id, ['active'], 'completed', {
        actualEndAt: now,
        completedReason: 'elapsed',
      });
      if (!updated) continue;
      await this.summaries.recompute(s.id, 'completed');
      await this.audit.record(userId, 'session.auto_completed', { sessionId: s.id });
    }

    // Combined sessions whose objective was reported done and whose minimum
    // time then elapsed while the dashboard was closed.
    const reported = await this.repo.findActiveWithTaskCompleted(userId);
    const expiredIds = new Set(expired.map((s) => s.id));
    for (const s of reported) {
      if (expiredIds.has(s.id)) continue;
      const mode = (s.completionMode ?? 'fixed_duration') as CompletionMode;
      const eligible = mode === 'task_completion' || this.halfCommittedElapsed(s, now);
      if (!eligible) continue;
      const updated = await this.repo.transition(s.id, ['active'], 'completed', {
        actualEndAt: now,
        completedReason: 'task_completed',
      });
      if (updated) {
        await this.summaries.recompute(s.id, 'completed');
        await this.audit.record(userId, 'session.auto_completed', { sessionId: s.id, reason: 'task_completed' });
      }
    }
  }
}

function toSessionDto(session: FocusSession) {
  return {
    id: session.id,
    goalId: session.goalId,
    goalTitle: session.goalTitle,
    activityType: session.activityType as any,
    activityTitle: session.activityTitle,
    activityDescription: session.activityDescription,
    deviceId: session.deviceId,
    status: session.status as any,
    strictness: session.strictness as 'normal' | 'strict',
    completionMode: (session.completionMode ?? 'fixed_duration') as CompletionMode,
    maxDurationMinutes: session.maxDurationMinutes ?? null,
    breakPlan: (session.breakPlan as BreakPlan | null) ?? null,
    durationMinutes: session.durationMinutes,
    startAt: session.startAt?.toISOString() ?? null,
    scheduledEndAt: session.scheduledEndAt?.toISOString() ?? null,
    actualEndAt: session.actualEndAt?.toISOString() ?? null,
    taskCompletedAt: session.taskCompletedAt?.toISOString() ?? null,
    completedReason: session.completedReason as any,
    createdAt: session.createdAt.toISOString(),
  };
}

export type StoredSessionRule = {
  kind: 'domain' | 'category' | 'page';
  value: string;
  label: string;
  source: 'manual' | 'ai_recommended';
  effect: 'block' | 'allow';
};

/**
 * Normalises a user-configured learning resource. A bare domain (or a URL
 * with no path) allows that host; a URL with a path becomes an exact page
 * allow rule so shared platforms are not allowed wholesale.
 */
export function normalizeLearningResource(input: { value: string; label?: string }): {
  kind: 'domain' | 'page';
  value: string;
  label: string;
} {
  const raw = input.value.trim();
  if (!raw) throw AppError.validation('Enter a learning resource website or page link.');
  const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`;
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    throw AppError.validation(`"${raw}" is not a valid website or page link.`);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw AppError.validation('Learning resources must be http:// or https:// links or plain domains.');
  }
  const host = normalizeHostname(url.hostname);
  if (!host) throw AppError.validation(`"${raw}" is not a valid website or page link.`);
  const path = url.pathname.replace(/\/+$/, '');
  if (!path) {
    return { kind: 'domain', value: host, label: (input.label?.trim() || host).slice(0, 120) };
  }
  const identity = normalizePageIdentity(url.toString());
  if (!identity || identity === INVALID_PAGE_IDENTITY || identity.length > 512) {
    throw AppError.validation(`"${raw}" is not a valid page link.`);
  }
  return {
    kind: 'page',
    value: identity,
    label: (input.label?.trim() || `${host}${path}`).slice(0, 120),
  };
}

/**
 * Returns the ISO-week Monday 00:00:00 UTC for a given date.
 * Exported so analytics can reuse it without introducing a circular
 * dependency on the session service itself.
 */
export function startOfIsoWeek(date: Date): Date {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  // getUTCDay(): 0=Sun, 1=Mon … 6=Sat; shift to Mon=0
  const day = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - day);
  return d;
}
