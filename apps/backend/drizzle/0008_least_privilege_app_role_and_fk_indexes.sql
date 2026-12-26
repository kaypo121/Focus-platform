-- Security and maintenance hardening.
--
-- 1. Create a least-privilege application role. The runtime API connects as
--    focusguard_app (NOSUPERUSER, NOBYPASSRLS, DML only); migrations continue
--    to run as the owning/admin role (MIGRATION_DATABASE_URL). The password is
--    never stored in migrations: `pnpm db:provision-app-role` sets it from
--    APP_DATABASE_PASSWORD.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'focusguard_app') THEN
    CREATE ROLE focusguard_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  ELSE
    ALTER ROLE focusguard_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
END
$$;

REVOKE ALL ON SCHEMA public FROM focusguard_app;
GRANT USAGE ON SCHEMA public TO focusguard_app;

REVOKE ALL ON ALL TABLES IN SCHEMA public FROM focusguard_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO focusguard_app;

REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM focusguard_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO focusguard_app;

-- Future tables/sequences created by the migration role are automatically
-- granted to the application role.
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO focusguard_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO focusguard_app;

-- The application role must not be able to inspect or alter migration state.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.schemata WHERE schema_name = 'drizzle') THEN
    REVOKE ALL ON SCHEMA drizzle FROM focusguard_app;
  END IF;
END
$$;

-- 2. Indexes on foreign-key columns that previously lacked one (avoids
--    sequential scans on joins and cascading deletes/updates).
CREATE INDEX IF NOT EXISTS "classification_feedback_result_idx"
  ON "classification_feedback" USING btree ("result_id");
CREATE INDEX IF NOT EXISTS "classification_results_goal_idx"
  ON "classification_results" USING btree ("goal_id");
CREATE INDEX IF NOT EXISTS "emergency_releases_user_idx"
  ON "emergency_releases" USING btree ("user_id");
CREATE INDEX IF NOT EXISTS "focus_sessions_task_plan_idx"
  ON "focus_sessions" USING btree ("task_plan_id");
CREATE INDEX IF NOT EXISTS "session_devices_user_idx"
  ON "session_devices" USING btree ("user_id");
