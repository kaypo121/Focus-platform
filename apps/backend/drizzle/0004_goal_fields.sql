ALTER TABLE "goals" ADD COLUMN IF NOT EXISTS "expected_outcome" text;
ALTER TABLE "goals" ADD COLUMN IF NOT EXISTS "deadline_at" timestamptz;
ALTER TABLE "goals" ADD COLUMN IF NOT EXISTS "priority" text NOT NULL DEFAULT 'medium';
DO $$ BEGIN
  ALTER TABLE "goals" ADD CONSTRAINT "goals_priority_check" CHECK ("priority" IN ('low','medium','high','critical'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
