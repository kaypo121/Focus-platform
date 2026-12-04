-- Study Focus Mode: study metadata on goals + completion modes on sessions.
-- Additive and idempotent; existing goals/sessions keep working unchanged.

ALTER TABLE "goals" ADD COLUMN IF NOT EXISTS "subject" text;
ALTER TABLE "goals" ADD COLUMN IF NOT EXISTS "topic" text;
ALTER TABLE "goals" ADD COLUMN IF NOT EXISTS "source_text" text;
ALTER TABLE "goals" ADD COLUMN IF NOT EXISTS "learning_objectives" jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE "goals" ADD COLUMN IF NOT EXISTS "expected_outcomes" jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE "goals" ADD COLUMN IF NOT EXISTS "relevant_categories" jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE "goals" ADD COLUMN IF NOT EXISTS "recommended_restrictions" jsonb NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE "focus_sessions" ADD COLUMN IF NOT EXISTS "completion_mode" text NOT NULL DEFAULT 'fixed_duration';
ALTER TABLE "focus_sessions" ADD COLUMN IF NOT EXISTS "max_duration_minutes" integer;
ALTER TABLE "focus_sessions" ADD COLUMN IF NOT EXISTS "task_completed_at" timestamptz;
ALTER TABLE "focus_sessions" ADD COLUMN IF NOT EXISTS "extra_restrictions" jsonb NOT NULL DEFAULT '[]'::jsonb;
DO $$ BEGIN
  ALTER TABLE "focus_sessions" ADD CONSTRAINT "focus_sessions_completion_mode_check" CHECK ("completion_mode" IN ('fixed_duration','task_completion','combined'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
