import { Body, Controller, HttpCode, Inject, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { activityBatchRequestSchema, type ActivityBatchRequest } from '@focusguard/contracts';
import { ZodValidationPipe } from '../../common/zod-validation.pipe';
import { CurrentUser } from '../../common/current-user.decorator';
import type { AuthenticatedUser } from '../../common/jwt-auth.guard';
import { EventsService } from './events.service';

@ApiTags('activity')
@ApiBearerAuth()
@Controller('activity')
export class EventsController {
  constructor(@Inject(EventsService) private readonly events: EventsService) {}

  @Post('batch')
  @HttpCode(200)
  @ApiOperation({ summary: 'Ingest a batch of enforcement events (idempotent by event id)' })
  batch(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(activityBatchRequestSchema)) body: ActivityBatchRequest,
  ) {
    return this.events.ingest(user.id, body);
  }
}
