-- Planned breaks (ADR-0015): the break plan chosen before a session is committed.
-- Additive and idempotent. The break windows themselves live in the signed policy snapshot,
-- so enforcement never reads this column; it exists to show the plan back to the user.

ALTER TABLE "focus_sessions" ADD COLUMN IF NOT EXISTS "break_plan" jsonb;
