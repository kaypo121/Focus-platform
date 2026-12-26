import { createHash } from 'node:crypto';
import { CallHandler, ExecutionContext, Inject, Injectable, Logger, type NestInterceptor } from '@nestjs/common';
import type { Request, Response } from 'express';
import { and, eq } from 'drizzle-orm';
import { lastValueFrom, of, type Observable } from 'rxjs';
import { DATABASE, type Database } from '../db/db.module';
import { idempotencyKeys } from '../db/schema';
import { canonicalJson } from '@focusguard/policy-schema';
import { AppError } from './app-error';
import type { RequestWithUser } from './jwt-auth.guard';

/**
 * Idempotency for retriable writes.
 *
 * A client may retry a POST after a timeout. With an `Idempotency-Key` header
 * the second call replays the first response instead of creating a duplicate
 * session. Reusing a key with a different body is a conflict, not a replay.
 */
@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  private readonly logger = new Logger('Idempotency');

  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async intercept(context: ExecutionContext, next: CallHandler): Promise<Observable<unknown>> {
    const http = context.switchToHttp();
    const request = http.getRequest<RequestWithUser & Request>();
    const response = http.getResponse<Response>();
    const user = request.user;
    const key = request.header('idempotency-key');

    if (!user || !key) return next.handle();
    if (key.length < 8 || key.length > 128) {
      throw AppError.validation('Idempotency-Key must be between 8 and 128 characters.');
    }

    const endpoint = `${request.method} ${request.baseUrl ?? ''}${request.route?.path ?? request.path}`;
    const requestHash = createHash('sha256')
      .update(canonicalJson({ body: request.body ?? {}, endpoint }))
      .digest('hex');

    const [existing] = await this.db
      .select()
      .from(idempotencyKeys)
      .where(and(eq(idempotencyKeys.userId, user.id), eq(idempotencyKeys.key, key)))
      .limit(1);

    if (existing) {
      if (existing.requestHash !== requestHash) {
        throw new AppError(
          'IDEMPOTENCY_CONFLICT',
          'This Idempotency-Key was already used with a different request body.',
          409,
        );
      }
      if (existing.statusCode !== null) {
        response.status(existing.statusCode);
        response.setHeader('idempotent-replay', 'true');
        return of(existing.responseJson ?? undefined);
      }
      // A concurrent request is still in flight; ask the client to retry.
      throw new AppError('CONFLICT', 'A request with this Idempotency-Key is still being processed.', 409);
    }

    try {
      await this.db.insert(idempotencyKeys).values({ userId: user.id, key, endpoint, requestHash });
    } catch {
      throw new AppError('CONFLICT', 'A request with this Idempotency-Key is still being processed.', 409);
    }

    let result: unknown;
    try {
      result = await lastValueFrom(next.handle());
    } catch (error) {
      // A failed request must not poison the key forever.
      try {
        await this.db
          .delete(idempotencyKeys)
          .where(and(eq(idempotencyKeys.userId, user.id), eq(idempotencyKeys.key, key)));
      } catch {
        // Best effort; the original handler error is more useful.
      }
      throw error;
    }
    const statusCode = response.statusCode;

    try {
      await this.db
        .update(idempotencyKeys)
        .set({ statusCode, responseJson: result ?? null })
        .where(and(eq(idempotencyKeys.userId, user.id), eq(idempotencyKeys.key, key)));
    } catch (error) {
      // Never fail a successful write because the replay record could not be stored.
      this.logger.warn(
        JSON.stringify({ message: 'Failed to store idempotent response', error: (error as Error).message }),
      );
    }

    return of(result);
  }
}
