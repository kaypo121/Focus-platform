import { z } from 'zod';

export const accountExportResponseSchema = z.object({
  exportedAt: z.string(),
  schemaVersion: z.literal(1),
  user: z.object({
    id: z.string().uuid(),
    email: z.string(),
    displayName: z.string().nullable(),
    createdAt: z.string(),
  }),
  devices: z.array(z.record(z.string(), z.unknown())),
  goals: z.array(z.record(z.string(), z.unknown())),
  restrictions: z.array(z.record(z.string(), z.unknown())),
  sessions: z.array(z.record(z.string(), z.unknown())),
  policySnapshots: z.array(z.record(z.string(), z.unknown())),
  activityEvents: z.array(z.record(z.string(), z.unknown())),
  classificationResults: z.array(z.record(z.string(), z.unknown())),
  feedback: z.array(z.record(z.string(), z.unknown())),
  summaries: z.array(z.record(z.string(), z.unknown())),
  emergencyReleases: z.array(z.record(z.string(), z.unknown())),
  auditLogs: z.array(z.record(z.string(), z.unknown())),
  retention: z.object({
    activityEventsDays: z.number().int(),
    classificationCacheDays: z.number().int(),
    backups: z.string(),
  }),
});
export type AccountExportResponse = z.infer<typeof accountExportResponseSchema>;

export const deleteAccountRequestSchema = z.object({
  password: z.string().min(1).max(128),
  confirmation: z.literal('DELETE'),
});
export type DeleteAccountRequest = z.infer<typeof deleteAccountRequestSchema>;

export const platformFlagsSchema = z.object({
  classifierEnabled: z.boolean(),
  classifierProvider: z.string(),
  classifierModel: z.string(),
  classifierKillSwitch: z.boolean(),
  emergencyCooldownSeconds: z.number().int(),
  activityRetentionDays: z.number().int(),
  classificationCacheTtlDays: z.number().int(),
  strictModeAvailable: z.boolean(),
  minDurationMinutes: z.number().int(),
  maxDurationMinutes: z.number().int(),
  serverTime: z.string(),
});
export type PlatformFlags = z.infer<typeof platformFlagsSchema>;
