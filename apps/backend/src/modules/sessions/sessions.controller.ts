import { Body, Controller, Get, HttpCode, Inject, Param, ParseUUIDPipe, Post, Query, UseInterceptors } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import {
  ENFORCEMENT_STATUSES,
  completeSessionRequestSchema,
  emergencyExitRequestSchema,
  prepareSessionRequestSchema,
  type CompleteSessionRequest,
  type EmergencyExitRequest,
  type PrepareSessionRequest,
} from '@focusguard/contracts';
import { ZodValidationPipe } from '../../common/zod-validation.pipe';
import { CurrentUser } from '../../common/current-user.decorator';
import type { AuthenticatedUser } from '../../common/jwt-auth.guard';
import { IdempotencyInterceptor } from '../../common/idempotency.interceptor';
import { SessionsService } from './sessions.service';

const deviceQuerySchema = z.object({ deviceId: z.string().uuid().optional() });
const taskCompletionSchema = z.object({ deviceId: z.string().uuid() });
const acknowledgeSchema = z.object({
  deviceId: z.string().uuid(),
  policyVersion: z.coerce.number().int().min(0).max(1_000_000),
  enforcementStatus: z.enum(ENFORCEMENT_STATUSES),
});
const historyQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(50).optional(),
  cursor: z.string().max(200).optional(),
});

@ApiTags('sessions')
@ApiBearerAuth()
@Controller('sessions')
export class SessionsController {
  constructor(@Inject(SessionsService) private readonly sessions: SessionsService) {}

  @Post('prepare')
  @UseInterceptors(IdempotencyInterceptor)
  @ApiOperation({ summary: 'Create a session configuration and preview (not yet committed)' })
  prepare(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(prepareSessionRequestSchema)) body: PrepareSessionRequest,
  ) {
    return this.sessions.prepare(user.id, body);
  }

  @Get('active')
  @ApiQuery({ name: 'deviceId', required: false })
  @ApiOperation({ summary: 'Active session with its signed policy, finalising it if the end time passed' })
  active(
    @CurrentUser() user: AuthenticatedUser,
    @Query(new ZodValidationPipe(deviceQuerySchema)) query: { deviceId?: string },
  ) {
    return this.sessions.active(user.id, query.deviceId);
  }

  @Get('history')
  @ApiOperation({ summary: 'Paginated session history with weekly totals' })
  history(
    @CurrentUser() user: AuthenticatedUser,
    @Query(new ZodValidationPipe(historyQuerySchema)) query: { limit?: number; cursor?: string },
  ) {
    return this.sessions.history(user.id, query.limit ?? 20, query.cursor);
  }

  @Post(':id/start')
  @HttpCode(200)
  @UseInterceptors(IdempotencyInterceptor)
  @ApiOperation({ summary: 'Commit the session, sign the policy and start enforcement' })
  start(@CurrentUser() user: AuthenticatedUser, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.sessions.start(user.id, id);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Session detail' })
  get(@CurrentUser() user: AuthenticatedUser, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.sessions.get(user.id, id);
  }

  @Post(':id/ack')
  @HttpCode(200)
  @ApiOperation({ summary: 'Acknowledge session policy on a device (multi-device sync)' })
  acknowledge(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(acknowledgeSchema))
    body: { deviceId: string; policyVersion: number; enforcementStatus: string },
  ) {
    return this.sessions.acknowledge(user.id, id, body);
  }

  @Get(':id/devices')
  @ApiOperation({ summary: 'List devices enrolled/acknowledged for a session' })
  sessionDevices(@CurrentUser() user: AuthenticatedUser, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.sessions.sessionDevices(user.id, id);
  }

  @Get(':id/summary')
  @ApiOperation({ summary: 'Completion summary derived from recorded events' })
  summary(@CurrentUser() user: AuthenticatedUser, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.sessions.summary(user.id, id);
  }

  @Post(':id/complete')
  @HttpCode(200)
  @ApiOperation({ summary: 'Report completion after the committed end time' })
  complete(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(completeSessionRequestSchema)) body: CompleteSessionRequest,
  ) {
    return this.sessions.complete(user.id, id, body);
  }

  @Post(':id/task-completion')
  @HttpCode(200)
  @ApiOperation({ summary: 'Report the study objective done (task-completion / combined sessions)' })
  taskCompletion(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(taskCompletionSchema)) body: { deviceId: string },
  ) {
    return this.sessions.reportTaskCompletion(user.id, id, body);
  }

  @Post(':id/emergency-exit')
  @HttpCode(200)
  @UseInterceptors(IdempotencyInterceptor)
  @ApiOperation({ summary: 'Request an emergency release; returns a signed release after the cooldown' })
  emergencyExit(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(emergencyExitRequestSchema)) body: EmergencyExitRequest,
  ) {
    return this.sessions.emergencyExit(user.id, id, body);
  }
}

