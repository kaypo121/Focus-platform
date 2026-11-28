import { Controller, Get, Inject, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { ZodValidationPipe } from '../../common/zod-validation.pipe';
import { CurrentUser } from '../../common/current-user.decorator';
import type { AuthenticatedUser } from '../../common/jwt-auth.guard';
import { AnalyticsService } from './analytics.service';

const historyQuery = z.object({ weeks: z.coerce.number().int().min(1).max(52).optional() });

@ApiTags('analytics')
@ApiBearerAuth()
@Controller('analytics')
export class AnalyticsController {
  constructor(@Inject(AnalyticsService) private readonly analytics: AnalyticsService) {}

  @Get('summary')
  @ApiOperation({ summary: 'This week vs last week behavioural indicators' })
  summary(@CurrentUser() user: AuthenticatedUser) {
    return this.analytics.summary(user.id);
  }

  @Get('history')
  @ApiOperation({ summary: 'Weekly focused-time history' })
  history(
    @CurrentUser() user: AuthenticatedUser,
    @Query(new ZodValidationPipe(historyQuery)) query: { weeks?: number },
  ) {
    return this.analytics.history(user.id, query.weeks ?? 8);
  }
}
