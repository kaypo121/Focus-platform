import { Body, Controller, Get, HttpCode, Inject, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  heartbeatRequestSchema,
  registerDeviceRequestSchema,
  type HeartbeatRequest,
  type RegisterDeviceRequest,
} from '@focusguard/contracts';
import { ZodValidationPipe } from '../../common/zod-validation.pipe';
import { CurrentUser } from '../../common/current-user.decorator';
import type { AuthenticatedUser } from '../../common/jwt-auth.guard';
import { DevicesService } from './devices.service';

@ApiTags('devices')
@ApiBearerAuth()
@Controller('devices')
export class DevicesController {
  constructor(@Inject(DevicesService) private readonly devices: DevicesService) {}

  @Post('register')
  @ApiOperation({ summary: 'Register (or refresh) this browser extension as a device' })
  register(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(registerDeviceRequestSchema)) body: RegisterDeviceRequest,
  ) {
    return this.devices.register(user.id, body);
  }

  @Post('heartbeat')
  @HttpCode(200)
  @ApiOperation({ summary: 'Report enforcement health and receive server time' })
  heartbeat(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(heartbeatRequestSchema)) body: HeartbeatRequest,
  ) {
    return this.devices.heartbeat(user.id, body);
  }

  @Get()
  @ApiOperation({ summary: 'List devices for the current account' })
  async list(@CurrentUser() user: AuthenticatedUser) {
    return { devices: await this.devices.list(user.id) };
  }
}
