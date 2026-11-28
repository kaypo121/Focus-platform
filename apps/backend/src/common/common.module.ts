import { Global, Module } from '@nestjs/common';
import { AuditService } from './audit.service';
import { RateLimitService } from './rate-limit.service';
import { IdempotencyInterceptor } from './idempotency.interceptor';

@Global()
@Module({
  providers: [AuditService, RateLimitService, IdempotencyInterceptor],
  exports: [AuditService, RateLimitService, IdempotencyInterceptor],
})
export class CommonModule {}
