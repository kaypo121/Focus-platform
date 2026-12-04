import { Body, Controller, Get, HttpCode, Inject, Param, ParseUUIDPipe, Post, Query, UseInterceptors } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import {
  createStudyObjectiveRequestSchema,
  prepareStudySessionRequestSchema,
  studyStrategyRequestSchema,
  studyUnderstandingRequestSchema,
  type CreateStudyObjectiveRequest,
  type PrepareStudySessionRequest,
  type StudyStrategyRequest,
  type StudyUnderstandingRequest,
} from '@focusguard/contracts';
import { ZodValidationPipe } from '../../common/zod-validation.pipe';
import { CurrentUser } from '../../common/current-user.decorator';
import type { AuthenticatedUser } from '../../common/jwt-auth.guard';
import { IdempotencyInterceptor } from '../../common/idempotency.interceptor';
import { StudyService } from './study.service';

const historyQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(50).optional(),
});

@ApiTags('study')
@ApiBearerAuth()
@Controller('study')
export class StudyController {
  constructor(@Inject(StudyService) private readonly study: StudyService) {}

  @Post('understanding')
  @HttpCode(200)
  @ApiOperation({ summary: 'Extract a structured study understanding from a natural-language objective' })
  understand(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(studyUnderstandingRequestSchema)) body: StudyUnderstandingRequest,
  ) {
    return this.study.understand(user.id, body);
  }

  @Post('strategy')
  @HttpCode(200)
  @ApiOperation({ summary: 'Generate a deadline-aware study strategy from a study understanding' })
  strategy(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(studyStrategyRequestSchema)) body: StudyStrategyRequest,
  ) {
    return this.study.strategize(user.id, body);
  }

  @Get('objectives')
  @ApiOperation({ summary: 'List saved study objectives' })
  listObjectives(@CurrentUser() user: AuthenticatedUser) {
    return this.study.listObjectives(user.id);
  }

  @Post('objectives')
  @ApiOperation({ summary: 'Save a study objective' })
  createObjective(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(createStudyObjectiveRequestSchema)) body: CreateStudyObjectiveRequest,
  ) {
    return this.study.createObjective(user.id, body);
  }

  @Post('sessions/prepare')
  @HttpCode(200)
  @UseInterceptors(IdempotencyInterceptor)
  @ApiOperation({ summary: 'Create a study session configuration and preview (not yet committed)' })
  prepare(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(prepareStudySessionRequestSchema)) body: PrepareStudySessionRequest,
  ) {
    return this.study.prepare(user.id, body);
  }

  @Get('sessions/:id/report')
  @ApiOperation({ summary: 'Completion report for a study session' })
  report(@CurrentUser() user: AuthenticatedUser, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.study.report(user.id, id);
  }

  @Get('history')
  @ApiQuery({ name: 'limit', required: false })
  @ApiOperation({ summary: 'Study objectives and the reports of their sessions' })
  history(
    @CurrentUser() user: AuthenticatedUser,
    @Query(new ZodValidationPipe(historyQuerySchema)) query: { limit?: number },
  ) {
    return this.study.history(user.id, query.limit ?? 20);
  }
}
