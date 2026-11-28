import { z } from 'zod';

export const DEVICE_TYPES = ['chrome_extension', 'edge_extension', 'web'] as const;
export type DeviceType = (typeof DEVICE_TYPES)[number];

/**
 * Enforcement health is reported by the client, never inferred by the server.
 * `degraded` and `unknown` are distinct from `ok` on purpose: the UI must not
 * claim full protection when the extension has not verified its own rules.
 */
export const ENFORCEMENT_STATUSES = ['ok', 'degraded', 'permissions_revoked', 'offline', 'unknown'] as const;
export type EnforcementStatus = (typeof ENFORCEMENT_STATUSES)[number];

export const deviceSchema = z.object({
  id: z.string().uuid(),
  type: z.enum(DEVICE_TYPES),
  name: z.string(),
  browserVersion: z.string().nullable(),
  publicKey: z.string().nullable(),
  enforcementStatus: z.enum(ENFORCEMENT_STATUSES),
  lastSeenAt: z.string().nullable(),
  createdAt: z.string(),
});
export type Device = z.infer<typeof deviceSchema>;

export const registerDeviceRequestSchema = z.object({
  deviceId: z.string().uuid().optional(),
  type: z.enum(['chrome_extension', 'edge_extension']),
  name: z.string().trim().min(1).max(80),
  browserVersion: z.string().trim().max(64).optional(),
  publicKey: z.string().trim().max(256).optional(),
});
export type RegisterDeviceRequest = z.infer<typeof registerDeviceRequestSchema>;

export const heartbeatRequestSchema = z.object({
  deviceId: z.string().uuid(),
  enforcementStatus: z.enum(ENFORCEMENT_STATUSES),
  activeSessionId: z.string().uuid().nullable(),
  policyVerified: z.boolean(),
  rulesInstalled: z.number().int().min(0).max(10_000),
  permissionsOk: z.boolean(),
  localTime: z.string(),
  highWaterMark: z.string(),
  pendingEvents: z.number().int().min(0).max(100_000),
  degradedReason: z.string().max(200).optional(),
});
export type HeartbeatRequest = z.infer<typeof heartbeatRequestSchema>;

export const heartbeatResponseSchema = z.object({
  serverTime: z.string(),
  clockSkewMs: z.number().int(),
  /** Server-side view of the device's last-seen timestamp after this beat. */
  lastSeenAt: z.string(),
  /** True when the client's clock moved backwards relative to the server. */
  clockRollbackDetected: z.boolean(),
});
export type HeartbeatResponse = z.infer<typeof heartbeatResponseSchema>;
