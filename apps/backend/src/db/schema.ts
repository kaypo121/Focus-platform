import {
  boolean,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { relations } from 'drizzle-orm';

const timestamps = {
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
};

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  email: text('email').notNull(),
  passwordHash: text('password_hash').notNull(),
  displayName: text('display_name'),
  ...timestamps,
}, (table) => ({
  emailUnique: uniqueIndex('users_email_unique').on(table.email),
}));

export const refreshTokens = pgTable('refresh_tokens', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  tokenHash: text('token_hash').notNull(),
  familyId: uuid('family_id').notNull(),
  deviceId: uuid('device_id'),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  replacedByTokenId: uuid('replaced_by_token_id'),
  userAgent: text('user_agent'),
  ipHash: text('ip_hash'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => ({
  tokenHashUnique: uniqueIndex('refresh_tokens_hash_unique').on(table.tokenHash),
  userIdx: index('refresh_tokens_user_idx').on(table.userId),
  familyIdx: index('refresh_tokens_family_idx').on(table.familyId),
}));

export const devices = pgTable('devices', {
  id: uuid('id').primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  type: text('type').notNull(),
  name: text('name').notNull(),
  browserVersion: text('browser_version'),
  publicKey: text('public_key'),
  lastSeenAt: timestamp('last_seen_at', { withTimezone: true }),
  enforcementStatus: text('enforcement_status').notNull().default('unknown'),
  degradedReason: text('degraded_reason'),
  pendingEvents: integer('pending_events').notNull().default(0),
  ...timestamps,
}, (table) => ({
  userIdx: index('devices_user_idx').on(table.userId),
}));

export const goals = pgTable('goals', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  title: text('title').notNull(),
  description: text('description').notNull(),
  expectedOutcome: text('expected_outcome'),
  deadlineAt: timestamp('deadline_at', { withTimezone: true }),
  priority: text('priority').notNull().default('medium'),
  // Study Focus Mode metadata. Nullable/empty for ordinary goals.
  subject: text('subject'),
  topic: text('topic'),
  sourceText: text('source_text'),
  learningObjectives: jsonb('learning_objectives').notNull().default([]),
  expectedOutcomes: jsonb('expected_outcomes').notNull().default([]),
  relevantCategories: jsonb('relevant_categories').notNull().default([]),
  recommendedRestrictions: jsonb('recommended_restrictions').notNull().default([]),
  ...timestamps,
}, (table) => ({
  userIdx: index('goals_user_idx').on(table.userId),
}));

export const restrictionRules = pgTable('restriction_rules', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  kind: text('kind').notNull(),
  value: text('value').notNull(),
  ...timestamps,
}, (table) => ({
  userIdx: index('restriction_rules_user_idx').on(table.userId),
  userKindValueUnique: uniqueIndex('restriction_rules_user_kind_value_unique').on(
    table.userId,
    table.kind,
    table.value,
  ),
}));

export const taskPlans = pgTable('task_plans', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  goalId: uuid('goal_id').references(() => goals.id, { onDelete: 'set null' }),
  title: text('title').notNull(),
  description: text('description').notNull(),
  expectedOutcome: text('expected_outcome'),
  deadlineAt: timestamp('deadline_at', { withTimezone: true }),
  priority: text('priority').notNull().default('medium'),
  status: text('status').notNull().default('draft'),
  summary: text('summary').notNull(),
  steps: jsonb('steps').notNull().default([]),
  recommendedSessionMinutes: integer('recommended_session_minutes').notNull().default(50),
  recommendedSessionsPerDay: integer('recommended_sessions_per_day').notNull().default(2),
  suggestedBreakMinutes: integer('suggested_break_minutes').notNull().default(10),
  recommendedCategories: jsonb('recommended_categories').notNull().default([]),
  warnings: jsonb('warnings').notNull().default([]),
  aiModelVersion: text('ai_model_version'),
  ...timestamps,
}, (table) => ({
  userIdx: index('task_plans_user_idx').on(table.userId),
  goalIdx: index('task_plans_goal_idx').on(table.goalId),
}));

export const focusSessions = pgTable('focus_sessions', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  goalId: uuid('goal_id').references(() => goals.id, { onDelete: 'set null' }),
  taskPlanId: uuid('task_plan_id').references(() => taskPlans.id, { onDelete: 'set null' }),
  goalTitle: text('goal_title').notNull(),
  activityType: text('activity_type'),
  activityTitle: text('activity_title'),
  activityDescription: text('activity_description'),
  deviceId: uuid('device_id').references(() => devices.id, { onDelete: 'set null' }),
  status: text('status').notNull(),
  strictness: text('strictness').notNull(),
  durationMinutes: integer('duration_minutes').notNull(),
  // Completion conditions (Study Focus Mode). Default preserves prior behaviour.
  completionMode: text('completion_mode').notNull().default('fixed_duration'),
  maxDurationMinutes: integer('max_duration_minutes'),
  taskCompletedAt: timestamp('task_completed_at', { withTimezone: true }),
  restrictionIds: jsonb('restriction_ids').notNull().default([]),
  /** Session-scoped restriction values (e.g. AI-recommended). Expire with the session. */
  extraRestrictions: jsonb('extra_restrictions').notNull().default([]),
  /** Break plan chosen before commit (ADR-0015). The windows live in the signed policy. */
  breakPlan: jsonb('break_plan'),
  startAt: timestamp('start_at', { withTimezone: true }),
  scheduledEndAt: timestamp('scheduled_end_at', { withTimezone: true }),
  actualEndAt: timestamp('actual_end_at', { withTimezone: true }),
  completedReason: text('completed_reason'),
  emergencyReleased: boolean('emergency_released').notNull().default(false),
  ...timestamps,
}, (table) => ({
  userStatusIdx: index('focus_sessions_user_status_idx').on(table.userId, table.status),
  userCreatedIdx: index('focus_sessions_user_created_idx').on(table.userId, table.createdAt),
  deviceIdx: index('focus_sessions_device_idx').on(table.deviceId),
  goalIdx: index('focus_sessions_goal_idx').on(table.goalId),
  taskPlanIdx: index('focus_sessions_task_plan_idx').on(table.taskPlanId),
}));

export const sessionPolicySnapshots = pgTable('session_policy_snapshots', {
  id: uuid('id').primaryKey().defaultRandom(),
  sessionId: uuid('session_id').notNull().references(() => focusSessions.id, { onDelete: 'cascade' }),
  version: integer('version').notNull(),
  policyJson: jsonb('policy_json').notNull(),
  signature: text('signature').notNull(),
  keyId: text('key_id').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => ({
  sessionVersionUnique: uniqueIndex('session_policy_snapshots_session_version_unique').on(
    table.sessionId,
    table.version,
  ),
}));

export const activityEvents = pgTable('activity_events', {
  id: uuid('id').primaryKey(),
  sessionId: uuid('session_id').notNull().references(() => focusSessions.id, { onDelete: 'cascade' }),
  deviceId: uuid('device_id').notNull(),
  type: text('type').notNull(),
  domain: text('domain'),
  payload: jsonb('payload').notNull().default({}),
  occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => ({
  sessionCreatedIdx: index('activity_events_session_created_idx').on(table.sessionId, table.createdAt),
  typeIdx: index('activity_events_type_idx').on(table.type),
}));

export const classificationResults = pgTable('classification_results', {
  id: uuid('id').primaryKey().defaultRandom(),
  sessionId: uuid('session_id').notNull().references(() => focusSessions.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  goalId: uuid('goal_id').references(() => goals.id, { onDelete: 'set null' }),
  pageIdentity: text('page_identity').notNull(),
  urlHash: text('url_hash').notNull(),
  decision: text('decision').notNull(),
  category: text('category').notNull(),
  confidence: numeric('confidence', { precision: 4, scale: 3 }).notNull(),
  reason: text('reason').notNull(),
  reasonCode: text('reason_code').notNull(),
  source: text('source').notNull(),
  modelVersion: text('model_version').notNull(),
  latencyMs: integer('latency_ms').notNull().default(0),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => ({
  sessionCreatedIdx: index('classification_results_session_created_idx').on(table.sessionId, table.createdAt),
  userPageIdx: index('classification_results_user_page_idx').on(table.userId, table.pageIdentity),
  goalIdx: index('classification_results_goal_idx').on(table.goalId),
}));

export const classificationFeedback = pgTable('classification_feedback', {
  id: uuid('id').primaryKey().defaultRandom(),
  resultId: uuid('result_id').references(() => classificationResults.id, { onDelete: 'set null' }),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  sessionId: uuid('session_id').notNull().references(() => focusSessions.id, { onDelete: 'cascade' }),
  pageIdentity: text('page_identity').notNull(),
  domain: text('domain').notNull(),
  classifierDecision: text('classifier_decision').notNull(),
  userLabel: text('user_label').notNull(),
  note: text('note'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => ({
  userCreatedIdx: index('classification_feedback_user_created_idx').on(table.userId, table.createdAt),
  sessionIdx: index('classification_feedback_session_idx').on(table.sessionId),
  resultIdx: index('classification_feedback_result_idx').on(table.resultId),
}));

export const classificationCache = pgTable('classification_cache', {
  id: uuid('id').primaryKey().defaultRandom(),
  goalId: uuid('goal_id').notNull().references(() => goals.id, { onDelete: 'cascade' }),
  cacheKey: text('cache_key').notNull(),
  decision: text('decision').notNull(),
  category: text('category').notNull(),
  confidence: numeric('confidence', { precision: 4, scale: 3 }).notNull(),
  reason: text('reason').notNull(),
  modelVersion: text('model_version').notNull(),
  source: text('source').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
}, (table) => ({
  goalCacheKeyUnique: uniqueIndex('classification_cache_goal_key_unique').on(table.goalId, table.cacheKey),
  expiresIdx: index('classification_cache_expires_idx').on(table.expiresAt),
}));

export const sessionSummaries = pgTable('session_summaries', {
  id: uuid('id').primaryKey().defaultRandom(),
  sessionId: uuid('session_id').notNull().references(() => focusSessions.id, { onDelete: 'cascade' }),
  focusedSeconds: integer('focused_seconds').notNull().default(0),
  blocks: integer('blocks').notNull().default(0),
  overrides: integer('overrides').notNull().default(0),
  uncertain: integer('uncertain').notNull().default(0),
  decisions: integer('decisions').notNull().default(0),
  completionStatus: text('completion_status').notNull(),
  ...timestamps,
}, (table) => ({
  sessionUnique: uniqueIndex('session_summaries_session_unique').on(table.sessionId),
}));

export const emergencyReleases = pgTable('emergency_releases', {
  id: uuid('id').primaryKey().defaultRandom(),
  sessionId: uuid('session_id').notNull().references(() => focusSessions.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  deviceId: uuid('device_id').notNull(),
  reasonCategory: text('reason_category').notNull(),
  reason: text('reason').notNull(),
  requestedAt: timestamp('requested_at', { withTimezone: true }).notNull().defaultNow(),
  availableAt: timestamp('available_at', { withTimezone: true }).notNull(),
  releasedAt: timestamp('released_at', { withTimezone: true }),
  keyId: text('key_id'),
  signature: text('signature'),
  payload: jsonb('payload'),
}, (table) => ({
  sessionIdx: index('emergency_releases_session_idx').on(table.sessionId),
  userIdx: index('emergency_releases_user_idx').on(table.userId),
}));

export const auditLogs = pgTable('audit_logs', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
  action: text('action').notNull(),
  metadata: jsonb('metadata').notNull().default({}),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => ({
  userCreatedIdx: index('audit_logs_user_created_idx').on(table.userId, table.createdAt),
  actionIdx: index('audit_logs_action_idx').on(table.action),
}));

export const idempotencyKeys = pgTable('idempotency_keys', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  key: text('key').notNull(),
  endpoint: text('endpoint').notNull(),
  requestHash: text('request_hash').notNull(),
  statusCode: integer('status_code'),
  responseJson: jsonb('response_json'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => ({
  userKeyUnique: uniqueIndex('idempotency_keys_user_key_unique').on(table.userId, table.key),
}));

export const dailyUsage = pgTable('daily_usage', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  day: date('day').notNull(),
  llmCalls: integer('llm_calls').notNull().default(0),
  promptTokens: integer('prompt_tokens').notNull().default(0),
  completionTokens: integer('completion_tokens').notNull().default(0),
  costUsd: numeric('cost_usd', { precision: 12, scale: 6 }).notNull().default('0'),
}, (table) => ({
  userDayUnique: uniqueIndex('daily_usage_user_day_unique').on(table.userId, table.day),
}));

export const platformFlags = pgTable('platform_flags', {
  key: text('key').primaryKey(),
  value: jsonb('value').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const usersRelations = relations(users, ({ many }) => ({
  goals: many(goals),
  devices: many(devices),
  sessions: many(focusSessions),
  restrictions: many(restrictionRules),
}));

export const goalsRelations = relations(goals, ({ one, many }) => ({
  user: one(users, { fields: [goals.userId], references: [users.id] }),
  sessions: many(focusSessions),
}));

export const sessionsRelations = relations(focusSessions, ({ one, many }) => ({
  user: one(users, { fields: [focusSessions.userId], references: [users.id] }),
  goal: one(goals, { fields: [focusSessions.goalId], references: [goals.id] }),
  device: one(devices, { fields: [focusSessions.deviceId], references: [devices.id] }),
  snapshots: many(sessionPolicySnapshots),
  events: many(activityEvents),
  summary: one(sessionSummaries, {
    fields: [focusSessions.id],
    references: [sessionSummaries.sessionId],
  }),
}));

export type User = typeof users.$inferSelect;
export type Goal = typeof goals.$inferSelect;
export type Device = typeof devices.$inferSelect;
export type FocusSession = typeof focusSessions.$inferSelect;
export type RestrictionRule = typeof restrictionRules.$inferSelect;
export type SessionPolicySnapshot = typeof sessionPolicySnapshots.$inferSelect;
export type SessionSummaryRow = typeof sessionSummaries.$inferSelect;
export type ClassificationResultRow = typeof classificationResults.$inferSelect;


export const sessionDevices = pgTable('session_devices', {
  id: uuid('id').primaryKey().defaultRandom(),
  sessionId: uuid('session_id').notNull().references(() => focusSessions.id, { onDelete: 'cascade' }),
  deviceId: uuid('device_id').notNull().references(() => devices.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  state: text('state').notNull().default('pending'),
  policyVersion: integer('policy_version').notNull().default(1),
  acknowledgedAt: timestamp('acknowledged_at', { withTimezone: true }),
  enforcementStatus: text('enforcement_status').notNull().default('unknown'),
  lastSeenAt: timestamp('last_seen_at', { withTimezone: true }),
  ...timestamps,
}, (table) => ({
  sessionDeviceUnique: uniqueIndex('session_devices_session_device_unique').on(table.sessionId, table.deviceId),
  sessionIdx: index('session_devices_session_idx').on(table.sessionId),
  deviceIdx: index('session_devices_device_idx').on(table.deviceId),
  userIdx: index('session_devices_user_idx').on(table.userId),
}));

