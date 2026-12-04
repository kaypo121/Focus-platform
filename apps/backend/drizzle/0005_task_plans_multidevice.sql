CREATE TABLE IF NOT EXISTS "task_plans" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "goal_id" uuid REFERENCES "goals"("id") ON DELETE SET NULL,
  "title" text NOT NULL,
  "description" text NOT NULL,
  "expected_outcome" text,
  "deadline_at" timestamptz,
  "priority" text NOT NULL DEFAULT 'medium',
  "status" text NOT NULL DEFAULT 'draft',
  "summary" text NOT NULL,
  "steps" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "recommended_session_minutes" integer NOT NULL DEFAULT 50,
  "recommended_sessions_per_day" integer NOT NULL DEFAULT 2,
  "suggested_break_minutes" integer NOT NULL DEFAULT 10,
  "recommended_categories" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "warnings" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "ai_model_version" text,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "task_plans_user_idx" ON "task_plans"("user_id");
CREATE INDEX IF NOT EXISTS "task_plans_goal_idx" ON "task_plans"("goal_id");
DO $$ BEGIN
  ALTER TABLE "task_plans" ADD CONSTRAINT "task_plans_status_check" CHECK ("status" IN ('draft','approved','active','archived'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "task_plans" ADD CONSTRAINT "task_plans_priority_check" CHECK ("priority" IN ('low','medium','high','critical'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE IF EXISTS "focus_sessions" ADD COLUMN IF NOT EXISTS "task_plan_id" uuid REFERENCES "task_plans"("id") ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS "session_devices" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "session_id" uuid NOT NULL REFERENCES "focus_sessions"("id") ON DELETE CASCADE,
  "device_id" uuid NOT NULL REFERENCES "devices"("id") ON DELETE CASCADE,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "state" text NOT NULL DEFAULT 'pending',
  "policy_version" integer NOT NULL DEFAULT 1,
  "acknowledged_at" timestamptz,
  "enforcement_status" text NOT NULL DEFAULT 'unknown',
  "last_seen_at" timestamptz,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS "session_devices_session_device_unique" ON "session_devices"("session_id","device_id");
CREATE INDEX IF NOT EXISTS "session_devices_session_idx" ON "session_devices"("session_id");
CREATE INDEX IF NOT EXISTS "session_devices_device_idx" ON "session_devices"("device_id");
DO $$ BEGIN
  ALTER TABLE "session_devices" ADD CONSTRAINT "session_devices_state_check" CHECK ("state" IN ('pending','acknowledged','enforcing','degraded','completed'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
