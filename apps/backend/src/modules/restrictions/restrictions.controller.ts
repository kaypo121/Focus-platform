import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  CATEGORY_DESCRIPTIONS,
  CATEGORY_LABELS,
  RESTRICTION_CATEGORIES,
  createRestrictionRequestSchema,
  domainValueSchema,
  type CreateRestrictionRequest,
} from '@focusguard/contracts';
import { z } from 'zod';
import { ZodValidationPipe } from '../../common/zod-validation.pipe';
import { CurrentUser } from '../../common/current-user.decorator';
import type { AuthenticatedUser } from '../../common/jwt-auth.guard';
import { RestrictionsService } from './restrictions.service';

const updateRestrictionSchema = z.object({ value: domainValueSchema });

@ApiTags('restrictions')
@ApiBearerAuth()
@Controller('restrictions')
export class RestrictionsController {
  constructor(@Inject(RestrictionsService) private readonly restrictions: RestrictionsService) {}

  @Get('categories')
  @ApiOperation({ summary: 'Available restriction categories and their descriptions' })
  categories() {
    return {
      categories: RESTRICTION_CATEGORIES.map((value) => ({
        value,
        label: CATEGORY_LABELS[value],
        description: CATEGORY_DESCRIPTIONS[value],
      })),
    };
  }

  @Get()
  @ApiOperation({ summary: 'List saved restrictions' })
  async list(@CurrentUser() user: AuthenticatedUser) {
    return { restrictions: await this.restrictions.list(user.id) };
  }

  @Get(':id')
  get(@CurrentUser() user: AuthenticatedUser, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.restrictions.get(user.id, id);
  }

  @Post()
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(createRestrictionRequestSchema)) body: CreateRestrictionRequest,
  ) {
    return this.restrictions.create(user.id, body);
  }

  @Patch(':id')
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(updateRestrictionSchema)) body: { value: string },
  ) {
    return this.restrictions.update(user.id, id, body.value);
  }

  @Delete(':id')
  @HttpCode(204)
  async delete(@CurrentUser() user: AuthenticatedUser, @Param('id', new ParseUUIDPipe()) id: string) {
    await this.restrictions.delete(user.id, id);
  }
}
