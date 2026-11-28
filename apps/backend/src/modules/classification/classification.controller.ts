import { Body, Controller, Get, Inject, Post, UseInterceptors } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { ClassifyRequest, ClassifyResponse, FeedbackRequest } from '@focusguard/contracts';
import { classifyRequestSchema, feedbackRequestSchema } from '@focusguard/contracts';
import { ZodValidationPipe } from '../../common/zod-validation.pipe';
import { CurrentUser } from '../../common/current-user.decorator';
import type { AuthenticatedUser } from '../../common/jwt-auth.guard';
import { IdempotencyInterceptor } from '../../common/idempotency.interceptor';
import { ClassifierService } from './classifier.service';
import { FeedbackService } from './feedback.service';

@ApiTags('classification')
@ApiBearerAuth()
@Controller()
export class ClassificationController {
  constructor(
    @Inject(ClassifierService) private readonly classifier: ClassifierService,
    @Inject(FeedbackService) private readonly feedback: FeedbackService,
  ) {}

  @Post('classify')
  @ApiOperation({ summary: 'Goal-aware relevance decision for one page signal' })
  classify(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(classifyRequestSchema)) body: ClassifyRequest,
  ): Promise<ClassifyResponse> {
    return this.classifier.classify(user.id, body);
  }

  @Post('feedback')
  @UseInterceptors(IdempotencyInterceptor)
  @ApiOperation({ summary: 'Mark a classification wrong (or right) for evaluation' })
  async submitFeedback(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(feedbackRequestSchema)) body: FeedbackRequest,
  ) {
    return this.feedback.submit(user.id, body);
  }

  @Get('feedback/stats')
  @ApiOperation({ summary: 'Aggregate feedback counts for the current account' })
  async stats(@CurrentUser() user: AuthenticatedUser) {
    return this.feedback.stats(user.id);
  }
}
