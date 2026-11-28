-- Account deletion must remove every owned record, including signed policy
-- snapshots. Snapshots stay append-only for normal operations: this bypass only
-- applies to DELETEs inside a transaction that explicitly sets the flag, which
-- only AccountService.delete does.
CREATE OR REPLACE FUNCTION focusguard_policy_snapshots_immutable()
RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('focusguard.allow_snapshot_delete', true) = 'on' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'session_policy_snapshots is append-only';
END;
$$ LANGUAGE plpgsql;
