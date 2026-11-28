import { CallHandler, ExecutionContext, Injectable, Logger, type NestInterceptor } from '@nestjs/common';
import type { Response } from 'express';
import { tap } from 'rxjs/operators';
import type { RequestWithUser } from './jwt-auth.guard';

/**
 * Structured access log. Deliberately logs only allow-listed fields: method,
 * path, status, duration, request id and user id. Request/response bodies,
 * tokens and page content are never logged.
 */
@Injectable()
export class LoggingInterceptor implements NestInterceptor {
  private readonly logger = new Logger('http');

  intercept(context: ExecutionContext, next: CallHandler): ReturnType<CallHandler['handle']> {
    if (context.getType() !== 'http') return next.handle();
    const request = context.switchToHttp().getRequest<RequestWithUser>();
    const response = context.switchToHttp().getResponse<Response>();
    const startedAt = Date.now();

    return next.handle().pipe(
      tap({
        next: () => this.write(request, response, startedAt),
        error: () => this.write(request, response, startedAt),
      }),
    );
  }

  private write(request: RequestWithUser, response: Response, startedAt: number): void {
    const entry = {
      requestId: request.requestId,
      method: request.method,
      path: request.route?.path ? `${request.baseUrl ?? ''}${request.route.path}` : request.path,
      status: response.statusCode,
      durationMs: Date.now() - startedAt,
      userId: request.user?.id,
    };
    const line = JSON.stringify(entry);
    if (response.statusCode >= 500) this.logger.error(line);
    else if (response.statusCode >= 400) this.logger.warn(line);
    else this.logger.log(line);
  }
}
