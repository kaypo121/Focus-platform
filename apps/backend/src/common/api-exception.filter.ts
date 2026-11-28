import {
  ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { ZodError } from 'zod';
import { AppError } from './app-error';
import type { ApiErrorCode } from '@focusguard/contracts';

/**
 * Converts every thrown error into the single documented error envelope.
 * Internal details (stack traces, SQL messages, provider responses) are logged
 * server-side and never returned to the caller.
 */
@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger('ApiExceptionFilter');

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request & { requestId?: string; user?: { id: string } }>();
    const requestId = request.requestId ?? 'unknown';

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let code: ApiErrorCode = 'INTERNAL_ERROR';
    let message = 'An unexpected error occurred.';
    let details: Record<string, unknown> | undefined;
    let logLevel: 'warn' | 'error' = 'error';

    if (exception instanceof AppError) {
      status = exception.status;
      code = exception.code;
      message = exception.message;
      details = exception.details;
      logLevel = status >= 500 ? 'error' : 'warn';
    } else if (exception instanceof ZodError) {
      status = 400;
      code = 'VALIDATION_ERROR';
      message = 'The request contains invalid data.';
      details = {
        issues: exception.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
      };
      logLevel = 'warn';
    } else if (exception instanceof HttpException) {
      status = exception.getStatus();
      const body = exception.getResponse();
      message = typeof body === 'string' ? body : (body as { message?: string }).message ?? exception.message;
      code = status === 401 ? 'UNAUTHENTICATED' : status === 403 ? 'FORBIDDEN' : status === 404 ? 'RESOURCE_NOT_FOUND' : 'VALIDATION_ERROR';
      logLevel = 'warn';
    }

    if (status >= 500) {
      this.logger.error(
        JSON.stringify({
          requestId,
          method: request.method,
          path: request.path,
          userId: request.user?.id,
          error: exception instanceof Error ? exception.message : String(exception),
          stack: exception instanceof Error ? exception.stack?.split('\n').slice(0, 6).join(' | ') : undefined,
        }),
      );
    } else if (logLevel === 'warn') {
      this.logger.warn(
        JSON.stringify({ requestId, method: request.method, path: request.path, code, status }),
      );
    }

    if (details?.retryAfterSeconds) {
      response.setHeader('Retry-After', String(details.retryAfterSeconds));
    }
    response.status(status).json({ code, message, requestId, ...(details ? { details } : {}) });
  }
}
