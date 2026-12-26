import { Inject, Injectable } from '@nestjs/common';
import {
  recommendedRestrictionSchema,
  type CompletionMode,
  type CreateStudyObjectiveRequest,
  type PrepareSessionRequest,
  type PrepareStudySessionRequest,
  type PrepareStudySessionResponse,
  type StudyHistoryResponse,
  type StudyObjective,
  type StudyObjectiveList,
  type StudySessionReport,
  type StudyStrategyRequest,
  type StudyStrategyResponse,
  type StudyUnderstanding,
  type StudyUnderstandingRequest,
  type StudyUnderstandingResponse,
} from '@focusguard/contracts';
import { AppError } from '../../common/app-error';
import { AuditService } from '../../common/audit.service';
import type { Goal as GoalRow } from '../../db/schema';
import { GoalsRepository } from '../goals/goals.repository';
import { SessionsRepository } from '../sessions/sessions.repository';
import { SessionsService } from '../sessions/sessions.service';
import { SummariesService } from '../summaries/summaries.service';
import { StudyAiService } from './study-ai.service';

/**
 * Study Focus Mode orchestrator.
 *
 * Turns a natural-language study objective into a structured understanding and
 * a strategy, persists it as a goal with study metadata, and drives the
 * existing session pipeline (prepare → commit). It adds no new enforcement
 * path: the session it creates produces an ordinary signed policy that the
 * desktop agent and browser extension already know how to enforce.
 */
@Injectable()
export class StudyService {
  constructor(
    @Inject(StudyAiService) private readonly ai: StudyAiService,
    @Inject(GoalsRepository) private readonly goals: GoalsRepository,
    @Inject(SessionsService) private readonly sessions: SessionsService,
    @Inject(SessionsRepository) private readonly sessionsRepo: SessionsRepository,
    @Inject(SummariesService) private readonly summaries: SummariesService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  async understand(userId: string, input: StudyUnderstandingRequest): Promise<StudyUnderstandingResponse> {
    const outcome = await this.ai.understand(userId, input);
    await this.audit.record(userId, 'study.understood', {
      subject: outcome.value.subject,
      source: outcome.value.source,
      degraded: outcome.degraded,
    });
    return {
      understanding: outcome.value,
      degraded: outcome.degraded,
      warnings: outcome.warnings,
      serverTime: new Date().toISOString(),
    };
  }

  async strategize(userId: string, input: StudyStrategyRequest): Promise<StudyStrategyResponse> {
    const outcome = await this.ai.strategize(userId, input);
    await this.audit.record(userId, 'study.strategy_generated', {
      subject: input.understanding.subject,
      source: outcome.value.source,
      degraded: outcome.degraded,
    });
    return {
      strategy: outcome.value,
      degraded: outcome.degraded,
      warnings: outcome.warnings,
      serverTime: new Date().toISOString(),
    };
  }

  async listObjectives(userId: string): Promise<StudyObjectiveList> {
    const rows = await this.goals.listStudy(userId);
    return { objectives: rows.map(toStudyObjective) };
  }

  async createObjective(userId: string, input: CreateStudyObjectiveRequest): Promise<StudyObjective> {
    return this.persistObjective(userId, input.naturalLanguage, input.understanding);
  }

  /**
   * Prepare a study session. Resolves the understanding from a saved objective
   * or directly from the request, then creates a configuring session with the
   * chosen completion mode and session-scoped restrictions. Commit happens via
   * the ordinary `POST /sessions/:id/start`, which signs the policy.
   */
  async prepare(userId: string, input: PrepareStudySessionRequest): Promise<PrepareStudySessionResponse> {
    let objective: GoalRow | undefined;
    if (input.objectiveId) {
      objective = await this.goals.findForUser(userId, input.objectiveId);
      if (!objective) throw AppError.notFound('Study objective');
    }

    const understanding =
      input.understanding ?? (objective ? understandingFromGoal(objective) : null);
    if (!understanding) {
      throw AppError.validation('Provide a saved objective or an inline study understanding.');
    }

    // Persist the objective when requested and not already saved.
    let goalId = input.objectiveId ?? null;
    const warnings: string[] = [];
    if (!goalId && input.saveObjective) {
      const created = await this.persistObjective(userId, descriptionFromUnderstanding(understanding), understanding);
      goalId = created.id;
    }

    const request: PrepareSessionRequest = {
      goalId: goalId ?? undefined,
      activity: goalId
        ? undefined
        : {
            type: 'study',
            title: `${understanding.subject}: ${understanding.topic}`.slice(0, 120),
            description: understanding.learningObjectives.join('; ').slice(0, 2000),
          },
      durationMinutes: input.durationMinutes,
      strictness: input.strictness,
      restrictionIds: input.restrictionIds,
      extraRestrictions: input.extraRestrictions.filter((rule) => rule.effect !== 'allow'),
      learningResources: input.learningResources,
      completionMode: input.completionMode,
      maxDurationMinutes: input.maxDurationMinutes,
      breakPlan: input.breakPlan ?? null,
      deviceId: input.deviceId,
    };

    const prepared = await this.sessions.prepare(userId, request);

    // Manual (saved) restrictions and session-scoped restrictions both become
    // manual rules in the signed policy, so neither the AI nor a later edit
    // can override them.
    const appliedRestrictions = input.extraRestrictions.filter((rule) => rule.effect !== 'allow');
    warnings.push(...prepared.preview.warnings);
    if (input.extraRestrictions.length === 0) {
      warnings.push(
        'No AI-recommended restrictions were applied. The classifier will still evaluate activity against your objective.',
      );
    }

    return {
      session: prepared.session,
      understanding,
      strategy: input.strategy ?? null,
      appliedRestrictions,
      learningResources: prepared.preview.learningResources,
      warnings,
      serverTime: prepared.serverTime,
    };
  }

  /** Completion report for a study session, derived from recorded events. */
  async report(userId: string, sessionId: string): Promise<StudySessionReport> {
    const session = await this.sessions.get(userId, sessionId);
    return this.buildReport(session);
  }

  /** Study objectives and the reports of their sessions. */
  async history(userId: string, limit: number): Promise<StudyHistoryResponse> {
    const [objectiveRows, sessionRows] = await Promise.all([
      this.goals.listStudy(userId),
      this.sessionsRepo.historyForStudy(userId, limit),
    ]);
    const sessions = await Promise.all(sessionRows.map((session) => this.buildReport(session)));
    return { objectives: objectiveRows.map(toStudyObjective), sessions };
  }

  private async persistObjective(
    userId: string,
    sourceText: string,
    understanding: StudyUnderstanding,
  ): Promise<StudyObjective> {
    const title = `${understanding.subject} — ${understanding.topic}`.slice(0, 120);
    const row = await this.goals.create(userId, {
      title,
      description: sourceText.slice(0, 2000),
      expectedOutcome: understanding.expectedOutcomes[0],
      deadlineAt: understanding.deadlineAt,
      priority: understanding.priority,
      subject: understanding.subject,
      topic: understanding.topic,
      sourceText,
      learningObjectives: understanding.learningObjectives,
      expectedOutcomes: understanding.expectedOutcomes,
      relevantCategories: understanding.relevantCategories,
      recommendedRestrictions: understanding.recommendedRestrictions,
    });
    await this.audit.record(userId, 'study.objective_created', { goalId: row.id });
    return toStudyObjective(row);
  }

  private async buildReport(session: {
    id: string;
    status: string;
    completionMode: string | null;
    completedReason: string | null;
    goalTitle: string;
    durationMinutes: number;
    maxDurationMinutes: number | null;
    taskCompletedAt: Date | null;
    startAt: Date | null;
    actualEndAt: Date | null;
  }): Promise<StudySessionReport> {
    const [summary, topBlockedDomains] = await Promise.all([
      this.summaries.get(session.id),
      this.summaries.topBlockedDomains(session.id),
    ]);
    return {
      sessionId: session.id,
      status: session.status,
      completionMode: (session.completionMode ?? 'fixed_duration') as CompletionMode,
      completedReason: session.completedReason ?? null,
      goalTitle: session.goalTitle,
      durationMinutes: session.durationMinutes,
      focusedSeconds: summary?.focusedSeconds ?? 0,
      targetSeconds: (session.maxDurationMinutes ?? session.durationMinutes) * 60,
      blocks: summary?.blocks ?? 0,
      overrides: summary?.overrides ?? 0,
      uncertain: summary?.uncertain ?? 0,
      decisions: summary?.decisions ?? 0,
      topBlockedDomains,
      taskCompletedAt: session.taskCompletedAt?.toISOString() ?? null,
      startedAt: session.startAt?.toISOString() ?? null,
      endedAt: session.actualEndAt?.toISOString() ?? null,
    };
  }
}

function descriptionFromUnderstanding(understanding: StudyUnderstanding): string {
  const objectives = understanding.learningObjectives.join('; ');
  return (objectives || `${understanding.subject}: ${understanding.topic}`).slice(0, 2000);
}

function toStudyObjective(row: GoalRow): StudyObjective {
  return {
    id: row.id,
    title: row.title,
    subject: row.subject ?? '',
    topic: row.topic ?? '',
    description: row.description,
    expectedOutcome: row.expectedOutcome ?? null,
    deadlineAt: row.deadlineAt?.toISOString() ?? null,
    priority: (row.priority as StudyObjective['priority']) ?? 'medium',
    learningObjectives: asStringArray(row.learningObjectives),
    expectedOutcomes: asStringArray(row.expectedOutcomes),
    relevantCategories: asStringArray(row.relevantCategories),
    recommendedRestrictions: asRecommendedRestrictions(row.recommendedRestrictions),
    sourceText: row.sourceText ?? '',
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * Reconstruct a structured understanding from a stored objective. Labelled
 * source="heuristic" because it is a stored reconstruction, never a live model
 * call; no information is invented beyond the goal's own metadata.
 */
function understandingFromGoal(row: GoalRow): StudyUnderstanding {
  const subject = row.subject ?? row.title;
  const objectives = asStringArray(row.learningObjectives);
  return {
    subject,
    topic: row.topic ?? subject,
    learningObjectives: (objectives.length > 0 ? objectives : [row.title]).slice(0, 20),
    deadlineAt: row.deadlineAt?.toISOString() ?? null,
    priority: (row.priority as StudyUnderstanding['priority']) ?? 'medium',
    expectedOutcomes: asStringArray(row.expectedOutcomes).slice(0, 10),
    relevantCategories: asStringArray(row.relevantCategories).slice(0, 12),
    recommendedRestrictions: asRecommendedRestrictions(row.recommendedRestrictions).slice(0, 30),
    potentialDistractions: [],
    modelVersion: 'stored-objective',
    source: 'heuristic',
  };
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string');
}

function asRecommendedRestrictions(value: unknown): StudyObjective['recommendedRestrictions'] {
  if (!Array.isArray(value)) return [];
  const out: StudyObjective['recommendedRestrictions'] = [];
  for (const item of value) {
    const parsed = recommendedRestrictionSchema.safeParse(item);
    if (parsed.success) out.push(parsed.data);
  }
  return out;
}
