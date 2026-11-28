import { Controller, Get, Inject } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { PlatformFlags } from '@focusguard/contracts';
import { MAX_DURATION_MINUTES, MIN_DURATION_MINUTES } from '@focusguard/contracts';
import { CONFIG, type AppConfig } from '../../config/env';
import { FlagsService } from './flags.service';

@ApiTags('flags')
@ApiBearerAuth()
@Controller('flags')
export class FlagsController {
  constructor(
    @Inject(CONFIG) private readonly config: AppConfig,
    @Inject(FlagsService) private readonly flags: FlagsService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Runtime capabilities the clients should honour' })
  async get(): Promise<PlatformFlags> {
    const killSwitch = await this.flags.getBoolean('classifier_kill_switch', this.config.CLASSIFIER_KILL_SWITCH);
    return {
      classifierEnabled: !killSwitch,
      classifierProvider: this.config.CLASSIFIER_PROVIDER,
      classifierModel: this.config.CLASSIFIER_MODEL,
      classifierKillSwitch: killSwitch,
      emergencyCooldownSeconds: this.config.EMERGENCY_COOLDOWN_SECONDS,
      activityRetentionDays: this.config.ACTIVITY_RETENTION_DAYS,
      classificationCacheTtlDays: this.config.CLASSIFICATION_CACHE_TTL_DAYS,
      strictModeAvailable: true,
      minDurationMinutes: MIN_DURATION_MINUTES,
      maxDurationMinutes: MAX_DURATION_MINUTES,
      serverTime: new Date().toISOString(),
    };
  }
}
