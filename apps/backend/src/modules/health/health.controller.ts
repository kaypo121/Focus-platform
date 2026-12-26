import { Controller, Get, Inject, Req } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { sql } from 'drizzle-orm';
import { DATABASE, type Database } from '../../db/db.module';
import { AppError } from '../../common/app-error';
import { Public } from '../../common/jwt-auth.guard';
import { RateLimitService } from '../../common/rate-limit.service';

@ApiTags('health')
@Controller('health')
export class HealthController {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(RateLimitService) private readonly rateLimit: RateLimitService,
  ) {}

  @Public()
  @Get()
  @ApiOperation({ summary: 'Liveness/readiness probe with database status' })
  async check(@Req() req: { ip?: string }) {
    // Public and unauthenticated: bound how often one caller can hit the DB.
    const limited = this.rateLimit.consume(`health:${req.ip ?? 'unknown'}`, 120, 60_000);
    if (!limited.allowed) {
      throw AppError.rateLimited(limited.retryAfterSeconds, 'Too many health checks.');
    }
    let database: 'ok' | 'down' = 'ok';
    try {
      await this.db.execute(sql`select 1`);
    } catch {
      database = 'down';
    }
    // Keep the public response minimal: no provider/model names, kill-switch
    // state, environment or internal latency details.
    return {
      status: database === 'ok' ? 'ok' : 'down',
      database,
      serverTime: new Date().toISOString(),
    };
  }
}
