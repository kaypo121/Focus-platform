import { Body, Controller, Delete, Get, HttpCode, Inject, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  createGoalRequestSchema,
  focusPlanRequestSchema,
  updateGoalRequestSchema,
  type CreateGoalRequest,
  type FocusPlanRequest,
  type UpdateGoalRequest,
} from '@focusguard/contracts';
import { ZodValidationPipe } from '../../common/zod-validation.pipe';
import { CurrentUser } from '../../common/current-user.decorator';
import type { AuthenticatedUser } from '../../common/jwt-auth.guard';
import { GoalsService } from './goals.service';

@ApiTags('goals')
@ApiBearerAuth()
@Controller('goals')
export class GoalsController {
  constructor(@Inject(GoalsService) private readonly goals: GoalsService) {}

  @Get()
  @ApiOperation({ summary: 'List goals for the current account' })
  async list(@CurrentUser() user: AuthenticatedUser) {
    return { goals: await this.goals.list(user.id) };
  }

  @Post('plan')
  @HttpCode(200)
  @ApiOperation({ summary: 'Generate a deadline-aware focus plan' })
  plan(
    @CurrentUser() _user: AuthenticatedUser,
    @Body(new ZodValidationPipe(focusPlanRequestSchema)) body: FocusPlanRequest,
  ) {
    return this.goals.plan(body);
  }

  @Get(':id')
  get(@CurrentUser() user: AuthenticatedUser, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.goals.get(user.id, id);
  }

  @Post()
  @ApiOperation({ summary: 'Create a goal' })
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(createGoalRequestSchema)) body: CreateGoalRequest,
  ) {
    return this.goals.create(user.id, body);
  }

  @Patch(':id')
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(updateGoalRequestSchema)) body: UpdateGoalRequest,
  ) {
    return this.goals.update(user.id, id, body);
  }

  @Delete(':id')
  @HttpCode(204)
  async delete(@CurrentUser() user: AuthenticatedUser, @Param('id', new ParseUUIDPipe()) id: string) {
    await this.goals.delete(user.id, id);
  }
}
