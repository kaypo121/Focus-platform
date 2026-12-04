import { Inject, Injectable } from '@nestjs/common';
import type { CreateGoalRequest, FocusPlan, FocusPlanRequest, Goal, UpdateGoalRequest } from '@focusguard/contracts';
import { AppError } from '../../common/app-error';
import { AuditService } from '../../common/audit.service';
import { GoalsRepository } from './goals.repository';
import type { Goal as GoalRow } from '../../db/schema';

@Injectable()
export class GoalsService {
  constructor(
    @Inject(GoalsRepository) private readonly repo: GoalsRepository,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  async list(userId: string): Promise<Goal[]> {
    return (await this.repo.list(userId)).map(toGoal);
  }

  async get(userId: string, id: string): Promise<Goal> {
    const row = await this.repo.findForUser(userId, id);
    if (!row) throw AppError.notFound('Goal');
    return toGoal(row);
  }

  async create(userId: string, input: CreateGoalRequest): Promise<Goal> {
    const row = await this.repo.create(userId, input);
    await this.audit.record(userId, 'goal.created', { goalId: row.id });
    return toGoal(row);
  }

  async update(userId: string, id: string, input: UpdateGoalRequest): Promise<Goal> {
    if (Object.keys(input).length === 0) throw AppError.validation('Provide at least one field to update.');
    const row = await this.repo.update(userId, id, input);
    if (!row) throw AppError.notFound('Goal');
    await this.audit.record(userId, 'goal.updated', { goalId: id });
    return toGoal(row);
  }

  async delete(userId: string, id: string): Promise<void> {
    const deleted = await this.repo.delete(userId, id);
    if (!deleted) throw AppError.notFound('Goal');
    await this.audit.record(userId, 'goal.deleted', { goalId: id });
  }

  async assertOwned(userId: string, id: string): Promise<Goal> {
    const row = await this.repo.findForUser(userId, id);
    if (!row) throw AppError.notFound('Goal');
    return toGoal(row);
  }

  plan(input: FocusPlanRequest): FocusPlan {
    const now = Date.now();
    const deadlineMs = input.deadlineAt ? Date.parse(input.deadlineAt) : NaN;
    const hoursLeft = Number.isFinite(deadlineMs) ? Math.max(1, (deadlineMs - now) / 3_600_000) : null;
    const urgent = hoursLeft !== null && hoursLeft <= 48;
    const critical = input.priority === 'critical' || (hoursLeft !== null && hoursLeft <= 24);

    const recommendedSessionMinutes = critical ? 25 : urgent ? 35 : 50;
    const suggestedBreakMinutes = critical ? 5 : urgent ? 10 : 10;
    const sessionsPerDay = Math.max(1, Math.min(8, Math.floor((input.availableMinutesPerDay ?? 120) / (recommendedSessionMinutes + suggestedBreakMinutes))));

    const taskBreakdown = [
      { title: 'Clarify outcome', description: `Define what “done” means for ${input.title}.`, estimatedMinutes: 15 },
      { title: 'Gather resources', description: 'Open only materials relevant to the task and close known distractions.', estimatedMinutes: 20 },
      { title: 'Deep work block', description: `Work on the highest-value part of ${input.title}.`, estimatedMinutes: recommendedSessionMinutes },
      { title: 'Review and next step', description: 'Check progress, capture blockers, and plan the next block.', estimatedMinutes: 15 },
    ];

    const warnings: string[] = [];
    if (hoursLeft !== null && hoursLeft <= 0) warnings.push('The deadline is in the past. Update the deadline before committing a new plan.');
    if (critical) warnings.push('Deadline is tight. Use shorter sessions and avoid extending sessions beyond your scheduled breaks.');
    warnings.push('FocusGuard can restrict supported apps/sites, but it cannot guarantee task completion or prevent OS-level bypasses.');

    const summary = hoursLeft !== null
      ? `Deadline-aware plan: about ${Math.ceil(hoursLeft)} hour(s) remaining. Use ${sessionsPerDay} focused block(s) per day with ${suggestedBreakMinutes}-minute breaks.`
      : `Use ${sessionsPerDay} focused block(s) per day with ${suggestedBreakMinutes}-minute breaks.`;

    return {
      summary,
      taskBreakdown,
      recommendedSessionMinutes,
      recommendedSessionsPerDay: sessionsPerDay,
      suggestedBreakMinutes,
      recommendedCategories: ['social_media', 'games', 'streaming'],
      warnings,
      deadlineAware: hoursLeft !== null,
    };
  }
}

function toGoal(row: GoalRow): Goal {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    expectedOutcome: row.expectedOutcome ?? null,
    deadlineAt: row.deadlineAt?.toISOString() ?? null,
    priority: (row.priority as Goal['priority']) ?? 'medium',
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
