import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { Device, HeartbeatRequest, HeartbeatResponse, RegisterDeviceRequest } from '@focusguard/contracts';
import { AppError } from '../../common/app-error';
import { AuditService } from '../../common/audit.service';
import { DevicesRepository } from './devices.repository';

@Injectable()
export class DevicesService {
  constructor(
    @Inject(DevicesRepository) private readonly repo: DevicesRepository,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  async register(userId: string, input: RegisterDeviceRequest): Promise<Device> {
    const id = input.deviceId ?? randomUUID();
    const existing = await this.repo.findById(id);
    if (existing && existing.userId !== userId) {
      // Never let a second account take over an existing device id.
      throw new AppError('CONFLICT', 'This device id is already registered to another account.', 409);
    }
    const device = await this.repo.upsert({
      id,
      userId,
      type: input.type,
      name: input.name,
      browserVersion: input.browserVersion ?? null,
      publicKey: input.publicKey ?? null,
    });
    await this.audit.record(userId, 'device.registered', { deviceId: id, type: input.type });
    return toDevice(device);
  }

  async heartbeat(userId: string, input: HeartbeatRequest): Promise<HeartbeatResponse> {
    const now = new Date();
    const device = await this.repo.heartbeat(input.deviceId, userId, {
      enforcementStatus: input.enforcementStatus,
      degradedReason: input.degradedReason ?? null,
      pendingEvents: input.pendingEvents,
      lastSeenAt: now,
    });
    if (!device) throw AppError.notFound('Device');

    const localTime = Date.parse(input.localTime);
    const highWaterMark = Date.parse(input.highWaterMark);
    const clockSkewMs = Number.isFinite(localTime) ? now.getTime() - localTime : 0;
    const clockRollbackDetected =
      Number.isFinite(highWaterMark) && Number.isFinite(localTime) && localTime + 60_000 < highWaterMark;

    if (clockRollbackDetected) {
      await this.audit.record(userId, 'tamper.clock_rollback_detected', {
        deviceId: input.deviceId,
        skewMs: clockSkewMs,
      });
    }

    return {
      serverTime: now.toISOString(),
      clockSkewMs,
      lastSeenAt: now.toISOString(),
      clockRollbackDetected,
    };
  }

  async list(userId: string): Promise<Device[]> {
    const rows = await this.repo.listForUser(userId);
    return rows.map(toDevice);
  }

  /** Used by the sessions module to authorise device-bound operations. */
  async assertOwned(userId: string, deviceId: string): Promise<Device> {
    const device = await this.repo.findForUser(userId, deviceId);
    if (!device) throw AppError.notFound('Device');
    return toDevice(device);
  }
}

function toDevice(device: {
  id: string;
  type: string;
  name: string;
  browserVersion: string | null;
  publicKey: string | null;
  enforcementStatus: string;
  lastSeenAt: Date | null;
  createdAt: Date;
}): Device {
  return {
    id: device.id,
    type: device.type as Device['type'],
    name: device.name,
    browserVersion: device.browserVersion,
    publicKey: device.publicKey,
    enforcementStatus: device.enforcementStatus as Device['enforcementStatus'],
    lastSeenAt: device.lastSeenAt ? device.lastSeenAt.toISOString() : null,
    createdAt: device.createdAt.toISOString(),
  };
}
