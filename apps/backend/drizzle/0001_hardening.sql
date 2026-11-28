-- Hardening constraints that Drizzle's schema builder cannot express.

-- 1. At most one active session per user. Enforced by the database so a bug in
--    the service layer can never let a second session run in parallel.
CREATE UNIQUE INDEX IF NOT EXISTS focus_sessions_one_active_per_user
  ON focus_sessions (user_id)
  WHERE status = 'active';

-- 2. Signed policy snapshots are append-only. Updating or deleting one would
--    let a committed Strict session be re-written after the fact.
CREATE OR REPLACE FUNCTION focusguard_policy_snapshots_immutable()
RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'session_policy_snapshots is append-only';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS session_policy_snapshots_immutable ON session_policy_snapshots;
CREATE TRIGGER session_policy_snapshots_immutable
  BEFORE UPDATE OR DELETE ON session_policy_snapshots
  FOR EACH ROW EXECUTE FUNCTION focusguard_policy_snapshots_immutable();

-- 3. Guard the session lifecycle at the database level. Only the documented
--    transitions are allowed, and terminal states can never leave.
CREATE OR REPLACE FUNCTION focusguard_session_status_transition()
RETURNS trigger AS $$
BEGIN
  IF NEW.status = OLD.status THEN
    RETURN NEW;
  END IF;

  IF (OLD.status = 'configuring' AND NEW.status IN ('ready', 'active', 'completed')) OR
     (OLD.status = 'ready' AND NEW.status IN ('active', 'completed')) OR
     (OLD.status = 'active' AND NEW.status IN ('completed', 'unlocked')) THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'illegal focus_session status transition: % -> %', OLD.status, NEW.status;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS focus_sessions_status_transition ON focus_sessions;
CREATE TRIGGER focus_sessions_status_transition
  BEFORE UPDATE OF status ON focus_sessions
  FOR EACH ROW EXECUTE FUNCTION focusguard_session_status_transition();

-- 4. Committed session timing is immutable once the session is active or
--    finished. This is what makes "no pause, no shorten" a database fact.
CREATE OR REPLACE FUNCTION focusguard_session_timing_immutable()
RETURNS trigger AS $$
BEGIN
  IF OLD.status IN ('active', 'completed', 'unlocked') THEN
    IF NEW.start_at IS DISTINCT FROM OLD.start_at THEN
      RAISE EXCEPTION 'session start_at is immutable after commitment';
    END IF;
    IF OLD.scheduled_end_at IS NOT NULL
       AND NEW.scheduled_end_at IS DISTINCT FROM OLD.scheduled_end_at THEN
      RAISE EXCEPTION 'session scheduled_end_at is immutable after commitment';
    END IF;
    IF OLD.duration_minutes <> NEW.duration_minutes THEN
      RAISE EXCEPTION 'session duration is immutable after commitment';
    END IF;
    IF OLD.strictness <> NEW.strictness THEN
      RAISE EXCEPTION 'session strictness is immutable after commitment';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS focus_sessions_timing_immutable ON focus_sessions;
CREATE TRIGGER focus_sessions_timing_immutable
  BEFORE UPDATE ON focus_sessions
  FOR EACH ROW EXECUTE FUNCTION focusguard_session_timing_immutable();

-- 5. Restriction kinds are a closed set.
ALTER TABLE restriction_rules
  DROP CONSTRAINT IF EXISTS restriction_rules_kind_check;
ALTER TABLE restriction_rules
  ADD CONSTRAINT restriction_rules_kind_check CHECK (kind IN ('domain', 'category'));

-- 6. Session status and strictness are closed sets too.
ALTER TABLE focus_sessions
  DROP CONSTRAINT IF EXISTS focus_sessions_status_check;
ALTER TABLE focus_sessions
  ADD CONSTRAINT focus_sessions_status_check
  CHECK (status IN ('configuring', 'ready', 'active', 'completed', 'unlocked'));

ALTER TABLE focus_sessions
  DROP CONSTRAINT IF EXISTS focus_sessions_strictness_check;
ALTER TABLE focus_sessions
  ADD CONSTRAINT focus_sessions_strictness_check CHECK (strictness IN ('normal', 'strict'));

-- 7. Confidence must be a probability.
ALTER TABLE classification_results
  DROP CONSTRAINT IF EXISTS classification_results_confidence_check;
ALTER TABLE classification_results
  ADD CONSTRAINT classification_results_confidence_check CHECK (confidence >= 0 AND confidence <= 1);

ALTER TABLE classification_cache
  DROP CONSTRAINT IF EXISTS classification_cache_confidence_check;
ALTER TABLE classification_cache
  ADD CONSTRAINT classification_cache_confidence_check CHECK (confidence >= 0 AND confidence <= 1);
