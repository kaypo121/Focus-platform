import { Body, Controller, Get, HttpCode, Inject, Post, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import {
  loginRequestSchema,
  logoutRequestSchema,
  refreshRequestSchema,
  registerRequestSchema,
  type LoginRequest,
  type LogoutRequest,
  type RefreshRequest,
  type RegisterRequest,
} from '@focusguard/contracts';
import { ZodValidationPipe } from '../../common/zod-validation.pipe';
import { CurrentUser, RequestId } from '../../common/current-user.decorator';
import { Public, type AuthenticatedUser, type RequestWithUser } from '../../common/jwt-auth.guard';
import { AuthService } from './auth.service';

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(@Inject(AuthService) private readonly auth: AuthService) {}

  @Public()
  @Post('register')
  @ApiOperation({ summary: 'Create an account and start a session' })
  register(@Body(new ZodValidationPipe(registerRequestSchema)) body: RegisterRequest, @Req() req: Request) {
    return this.auth.register(body, meta(req));
  }

  @Public()
  @Post('login')
  @HttpCode(200)
  @ApiOperation({ summary: 'Exchange credentials for an access/refresh token pair' })
  login(@Body(new ZodValidationPipe(loginRequestSchema)) body: LoginRequest, @Req() req: Request) {
    return this.auth.login(body, meta(req));
  }

  @Public()
  @Post('refresh')
  @HttpCode(200)
  @ApiOperation({ summary: 'Rotate a refresh token' })
  refresh(@Body(new ZodValidationPipe(refreshRequestSchema)) body: RefreshRequest, @Req() req: Request) {
    return this.auth.refresh(body.refreshToken, meta(req));
  }

  @ApiBearerAuth()
  @Post('logout')
  @HttpCode(204)
  @ApiOperation({ summary: 'Revoke a refresh token, or every session' })
  async logout(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(logoutRequestSchema)) body: LogoutRequest,
  ): Promise<void> {
    await this.auth.logout(user.id, body.refreshToken, body.allDevices);
  }

  @ApiBearerAuth()
  @Get('me')
  @ApiOperation({ summary: 'Current account' })
  me(@CurrentUser() user: AuthenticatedUser) {
    return this.auth.me(user.id);
  }

  @Get('request-id')
  @Public()
  @ApiOperation({ summary: 'Echo the request id (diagnostics)' })
  requestId(@RequestId() requestId: string): { requestId: string } {
    return { requestId };
  }
}

function meta(req: Request): { ip?: string; userAgent?: string } {
  const forwarded = req.header('x-forwarded-for')?.split(',')[0]?.trim();
  return { ip: forwarded ?? (req as RequestWithUser).ip, userAgent: req.header('user-agent') ?? undefined };
}
