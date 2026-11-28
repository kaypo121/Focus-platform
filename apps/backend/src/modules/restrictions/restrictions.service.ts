import { Inject, Injectable } from '@nestjs/common';
import {
  CATEGORY_LABELS,
  isRestrictionCategory,
  type CreateRestrictionRequest,
  type Restriction,
} from '@focusguard/contracts';
import { AppError } from '../../common/app-error';
import { AuditService } from '../../common/audit.service';
import { RestrictionsRepository } from './restrictions.repository';
import type { RestrictionRule } from '../../db/schema';

@Injectable()
export class RestrictionsService {
  constructor(
    @Inject(RestrictionsRepository) private readonly repo: RestrictionsRepository,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  async list(userId: string): Promise<Restriction[]> {
    return (await this.repo.list(userId)).map(toRestriction);
  }

  async get(userId: string, id: string): Promise<Restriction> {
    const row = await this.repo.findForUser(userId, id);
    if (!row) throw AppError.notFound('Restriction');
    return toRestriction(row);
  }

  async create(userId: string, input: CreateRestrictionRequest): Promise<Restriction> {
    try {
      const row = await this.repo.create(userId, input.kind, input.value);
      await this.audit.record(userId, 'restriction.created', { restrictionId: row.id, kind: input.kind });
      return toRestriction(row);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new AppError('CONFLICT', 'That restriction already exists.', 409);
      }
      throw error;
    }
  }

  async update(userId: string, id: string, value: string): Promise<Restriction> {
    const existing = await this.repo.findForUser(userId, id);
    if (!existing) throw AppError.notFound('Restriction');
    const row = await this.repo.update(userId, id, value);
    if (!row) throw AppError.notFound('Restriction');
    await this.audit.record(userId, 'restriction.updated', { restrictionId: id });
    return toRestriction(row);
  }

  async delete(userId: string, id: string): Promise<void> {
    const deleted = await this.repo.delete(userId, id);
    if (!deleted) throw AppError.notFound('Restriction');
    await this.audit.record(userId, 'restriction.deleted', { restrictionId: id });
  }

  /**
   * Resolves the restriction ids a client asked for. Every id must belong to
   * the caller: silently ignoring unknown ids would let a stale dashboard
   * start a session with fewer blocks than the preview showed.
   */
  async resolveForSession(userId: string, ids: string[]): Promise<RestrictionRule[]> {
    if (ids.length === 0) return [];
    const rows = await this.repo.findManyForUser(userId, [...new Set(ids)]);
    if (rows.length !== new Set(ids).size) {
      throw AppError.validation('One or more restrictions do not exist for this account.');
    }
    return rows;
  }
}

function toRestriction(row: RestrictionRule): Restriction {
  const kind = row.kind === 'category' ? 'category' : 'domain';
  const label =
    kind === 'category' && isRestrictionCategory(row.value) ? CATEGORY_LABELS[row.value] : row.value;
  return {
    id: row.id,
    kind,
    value: row.value,
    label,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && (error as { code?: string }).code === '23505';
}
