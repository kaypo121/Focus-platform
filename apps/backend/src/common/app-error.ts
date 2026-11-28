import type { ApiErrorCode } from '@focusguard/contracts';

/** Domain error carrying a stable public code and an HTTP status. */
export class AppError extends Error {
  constructor(
    readonly code: ApiErrorCode,
    message: string,
    readonly status: number,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'AppError';
  }

  static validation(message: string, details?: Record<string, unknown>): AppError {
    return new AppError('VALIDATION_ERROR', message, 400, details);
  }
  static unauthenticated(message = 'Authentication required.'): AppError {
    return new AppError('UNAUTHENTICATED', message, 401);
  }
  static invalidCredentials(): AppError {
    return new AppError('INVALID_CREDENTIALS', 'Email or password is incorrect.', 401);
  }
  static forbidden(message = 'You do not have access to this resource.'): AppError {
    return new AppError('FORBIDDEN', message, 403);
  }
  static notFound(resource = 'Resource'): AppError {
    return new AppError('RESOURCE_NOT_FOUND', `${resource} could not be found.`, 404);
  }
  static conflict(message: string, details?: Record<string, unknown>): AppError {
    return new AppError('CONFLICT', message, 409, details);
  }
  static rateLimited(retryAfterSeconds: number, message = 'Too many requests. Try again shortly.'): AppError {
    return new AppError('RATE_LIMITED', message, 429, { retryAfterSeconds });
  }
  static sessionState(message: string): AppError {
    return new AppError('SESSION_STATE_INVALID', message, 409);
  }
}
