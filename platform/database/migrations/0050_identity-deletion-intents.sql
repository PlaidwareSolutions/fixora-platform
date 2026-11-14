-- 0050_identity-deletion-intents.sql (FIX-ID-006 Part B; version provisional, renumbered at merge)
-- owner: customer-identity
--
-- The two-phase deletion protocol of ADR-0017 on the Customer & Identity side (FIX-ID-006 plan
-- section 10). Expand only: one new table. Only SQL valid on PostgreSQL 16 and 18.
--
-- identity.deletion_intents is the tombstone of a user's account erasure: one row records that the
-- user's personal data is to be erased because a deletion request became due (0049) and where the
-- protocol stands. The data is untouched until the hard-delete pass. state moves REQUESTED -> CLEARED |
-- VETOED, CLEARED -> DELETED | VETOED and VETOED -> REQUESTED (the hold was released: a new
-- generation and a fresh veto window), as in diagnosis.deletion_intents. DELETED is final.
-- window_ends_at is set by the clearance of Trust & Risk and holds a value decided as policy data
-- (trust-risk.deletion-veto-window), never a literal here. The user row is kept after erasure
-- (anonymous internal id, FD-14 statement 3), so user_id stays. No row is ever deleted. At most one
-- open intent exists per user.

CREATE TABLE identity.deletion_intents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES identity.users (id),
  deletion_request_id uuid NOT NULL REFERENCES identity.deletion_requests (id),
  generation integer NOT NULL DEFAULT 1 CONSTRAINT deletion_intents_generation_check CHECK (generation >= 1),
  state text NOT NULL DEFAULT 'REQUESTED' CONSTRAINT deletion_intents_state_check
    CHECK (state IN ('REQUESTED', 'CLEARED', 'VETOED', 'DELETED')),
  requested_at timestamptz NOT NULL,
  window_ends_at timestamptz,
  decided_at timestamptz,
  deleted_at timestamptz,
  version integer NOT NULL DEFAULT 1 CONSTRAINT deletion_intents_version_check CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT deletion_intents_cleared_window_check
    CHECK (state <> 'CLEARED' OR (window_ends_at IS NOT NULL AND decided_at IS NOT NULL)),
  CONSTRAINT deletion_intents_deleted_check CHECK ((state = 'DELETED') = (deleted_at IS NOT NULL))
);

CREATE UNIQUE INDEX deletion_intents_open_user_key
  ON identity.deletion_intents (user_id) WHERE state <> 'DELETED';
CREATE INDEX deletion_intents_cleared_window_idx
  ON identity.deletion_intents (window_ends_at) WHERE state = 'CLEARED';

CREATE FUNCTION identity.deletion_intents_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.user_id IS DISTINCT FROM OLD.user_id
    OR NEW.deletion_request_id IS DISTINCT FROM OLD.deletion_request_id
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'identity.deletion_intents identity columns are fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'deletion_intents_identity_fixed';
  END IF;
  IF OLD.state = 'DELETED' THEN
    RAISE EXCEPTION 'identity.deletion_intents rows are final once DELETED'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'deletion_intents_final';
  END IF;
  IF NOT (
    OLD.state = NEW.state
    OR (OLD.state = 'REQUESTED' AND NEW.state IN ('CLEARED', 'VETOED'))
    OR (OLD.state = 'CLEARED' AND NEW.state IN ('DELETED', 'VETOED'))
    OR (OLD.state IN ('VETOED') AND NEW.state = 'REQUESTED' AND NEW.generation = OLD.generation + 1)
  ) THEN
    RAISE EXCEPTION 'identity.deletion_intents state move is not permitted'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'deletion_intents_state_move';
  END IF;
  IF (NEW.generation IS DISTINCT FROM OLD.generation OR NEW.requested_at IS DISTINCT FROM OLD.requested_at)
    AND NOT (NEW.state = 'REQUESTED' AND NEW.generation = OLD.generation + 1) THEN
    RAISE EXCEPTION 'identity.deletion_intents generation and requested_at move only on a re-open'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'deletion_intents_fields_fixed';
  END IF;
  IF (NEW.window_ends_at IS DISTINCT FROM OLD.window_ends_at OR NEW.decided_at IS DISTINCT FROM OLD.decided_at)
    AND NOT ((OLD.state = 'REQUESTED' AND NEW.state = 'CLEARED')
             OR (NEW.state = 'REQUESTED' AND NEW.generation = OLD.generation + 1)) THEN
    RAISE EXCEPTION 'identity.deletion_intents window and decision instant move only on a clearance or a re-open'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'deletion_intents_fields_fixed';
  END IF;
  IF NEW.state = 'REQUESTED' AND (NEW.window_ends_at IS NOT NULL OR NEW.decided_at IS NOT NULL) THEN
    RAISE EXCEPTION 'identity.deletion_intents a REQUESTED intent carries no window and no decision instant'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'deletion_intents_fields_fixed';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER deletion_intents_guard_update
  BEFORE UPDATE ON identity.deletion_intents
  FOR EACH ROW EXECUTE FUNCTION identity.deletion_intents_guard();
CREATE TRIGGER deletion_intents_reject_delete
  BEFORE DELETE ON identity.deletion_intents
  FOR EACH ROW EXECUTE FUNCTION identity.reject_append_only_change();
CREATE TRIGGER deletion_intents_reject_truncate
  BEFORE TRUNCATE ON identity.deletion_intents
  FOR EACH STATEMENT EXECUTE FUNCTION identity.reject_append_only_change();

COMMENT ON TABLE identity.deletion_intents IS
  'ADR-0017 tombstones of account erasure: where the veto-window protocol stands for a due deletion request. Final once DELETED.';
