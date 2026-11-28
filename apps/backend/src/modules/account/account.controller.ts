import { Body, Controller, Delete, Get, HttpCode, Inject, Post, UseInterceptors } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { deleteAccountRequestSchema, type DeleteAccountRequest } from '@focusguard/contracts';
import { ZodValidationPipe } from '../../common/zod-validation.pipe';
import { CurrentUser } from '../../common/current-user.decorator';
import type { AuthenticatedUser } from '../../common/jwt-auth.guard';
import { IdempotencyInterceptor } from '../../common/idempotency.interceptor';
import { AccountService } from './account.service';

@ApiTags('account')
@ApiBearerAuth()
@Controller('account')
export class AccountController {
  constructor(@Inject(AccountService) private readonly account: AccountService) {}

  @Post('export')
  @HttpCode(200)
  @UseInterceptors(IdempotencyInterceptor)
  @ApiOperation({ summary: 'Export all personal data as JSON' })
  export(@CurrentUser() user: AuthenticatedUser) {
    return this.account.export(user.id);
  }

  @Delete()
  @HttpCode(204)
  @ApiOperation({ summary: 'Permanently delete the account and all owned records' })
  async delete(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(deleteAccountRequestSchema)) body: DeleteAccountRequest,
  ): Promise<void> {
    await this.account.delete(user.id, body.password);
  }

  @Get('privacy')
  @ApiOperation({ summary: 'What is collected, what is never collected, and retention windows' })
  privacy() {
    return this.account.privacy();
  }
}
