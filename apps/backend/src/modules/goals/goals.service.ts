import { Inject, Injectable } from '@nestjs/common';
import type { CreateGoalRequest, Goal, UpdateGoalRequest } from '@focusguard/contracts';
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

  /** Authorises a goal for session preparation without leaking other users' ids. */
  async assertOwned(userId: string, id: string): Promise<Goal> {
    const row = await this.repo.findForUser(userId, id);
    if (!row) throw AppError.notFound('Goal');
    return toGoal(row);
  }
}

function toGoal(row: GoalRow): Goal {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
