import { Controller, Get, Inject } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { sql } from 'drizzle-orm';
import { DATABASE, type Database } from '../../db/db.module';
import { Public } from '../../common/jwt-auth.guard';
import { CONFIG, type AppConfig } from '../../config/env';
import { ClassifierService } from '../classification/classifier.service';

@ApiTags('health')
@Controller('health')
export class HealthController {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(CONFIG) private readonly config: AppConfig,
    @Inject(ClassifierService) private readonly classifier: ClassifierService,
  ) {}

  @Public()
  @Get()
  @ApiOperation({ summary: 'Liveness/readiness probe with dependency status' })
  async check() {
    const startedAt = Date.now();
    let database: 'ok' | 'down' = 'ok';
    try {
      await this.db.execute(sql`select 1`);
    } catch {
      database = 'down';
    }
    const classifier = await this.classifier.status();
    return {
      status: database === 'ok' ? 'ok' : 'down',
      database,
      databaseLatencyMs: Date.now() - startedAt,
      classifier,
      environment: this.config.NODE_ENV,
      serverTime: new Date().toISOString(),
    };
  }
}
