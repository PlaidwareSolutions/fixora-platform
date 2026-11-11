-- 0046_home-waitlist-deletion-intents.sql (FIX-HOME-007; version provisional, renumbered at merge)
-- owner: home-intelligence
--
-- The two-phase deletion protocol of ADR-0017 on the Home Intelligence side (FIX-HOME-007 plan
-- sections 2 and 3). Expand only: one new table. Only SQL valid on PostgreSQL 16 and 18.
--
-- home.waitlist_deletion_intents is the tombstone of a user's waitlist entries: one row records that
-- the entries the user had at requested_at are to be erased, why (the waitlist consent was withdrawn,
-- or the account deletion is due) and where the protocol stands. The entries are untouched until the
-- hard-delete pass. state moves REQUESTED -> CLEARED | VETOED, CLEARED -> DELETED | VETOED and
-- VETOED -> REQUESTED (the hold was released: a new generation and a fresh veto window, as in
-- diagnosis.deletion_intents). DELETED is final and erases the person link (user_id becomes null,
-- FD-14 statement 2). window_ends_at is set by the clearance of Trust & Risk and holds a value decided
-- as policy data (trust-risk.deletion-veto-window), never a literal here. No row is ever deleted.
-- At most one open intent exists per user and reason.
--
-- Two instants, two jobs. requested_at anchors the veto window and is reset by every re-open or
-- reset. entries_cutoff_at is the erasure cutoff: the hard delete removes only entries created at or
-- before it. It is set from the withdrawal's effective instant, never moved by a re-open, and only
-- ever advanced by a protocol reset (a later withdrawal while the intent is open): the intent returns
-- to REQUESTED at the next generation with the window and decision cleared, so every cutoff has a
-- full veto window granted after it was set.

CREATE TABLE home.waitlist_deletion_intents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- the erasure removes the person link exactly: DELETED if and only if user_id is NULL
  user_id uuid CONSTRAINT waitlist_deletion_intents_user_id_check CHECK ((state = 'DELETED') = (user_id IS NULL)),
  reason text NOT NULL CONSTRAINT waitlist_deletion_intents_reason_check
    CHECK (reason IN ('CONSENT_WITHDRAWN', 'ACCOUNT_DELETION')),
  generation integer NOT NULL DEFAULT 1 CONSTRAINT waitlist_deletion_intents_generation_check CHECK (generation >= 1),
  state text NOT NULL DEFAULT 'REQUESTED' CONSTRAINT waitlist_deletion_intents_state_check
    CHECK (state IN ('REQUESTED', 'CLEARED', 'VETOED', 'DELETED')),
  requested_at timestamptz NOT NULL,
  entries_cutoff_at timestamptz NOT NULL,
  window_ends_at timestamptz,
  decided_at timestamptz,
  deleted_at timestamptz,
  version integer NOT NULL DEFAULT 1 CONSTRAINT waitlist_deletion_intents_version_check CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT waitlist_deletion_intents_cleared_window_check
    CHECK (state <> 'CLEARED' OR (window_ends_at IS NOT NULL AND decided_at IS NOT NULL)),
  CONSTRAINT waitlist_deletion_intents_deleted_check CHECK ((state = 'DELETED') = (deleted_at IS NOT NULL))
);

CREATE UNIQUE INDEX waitlist_deletion_intents_open_user_reason_key
  ON home.waitlist_deletion_intents (user_id, reason) WHERE state <> 'DELETED';
CREATE INDEX waitlist_deletion_intents_cleared_window_idx
  ON home.waitlist_deletion_intents (window_ends_at) WHERE state = 'CLEARED';

CREATE FUNCTION home.waitlist_deletion_intents_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.reason IS DISTINCT FROM OLD.reason
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
    OR (NEW.user_id IS DISTINCT FROM OLD.user_id AND NEW.state <> 'DELETED') THEN
    RAISE EXCEPTION 'home.waitlist_deletion_intents identity columns are fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'waitlist_deletion_intents_identity_fixed';
  END IF;
  IF OLD.state = 'DELETED' THEN
    RAISE EXCEPTION 'home.waitlist_deletion_intents rows are final once DELETED'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'waitlist_deletion_intents_final';
  END IF;
  IF NOT (
    OLD.state = NEW.state
    OR (OLD.state = 'REQUESTED' AND NEW.state IN ('CLEARED', 'VETOED'))
    OR (OLD.state = 'CLEARED' AND NEW.state IN ('DELETED', 'VETOED'))
    OR (OLD.state IN ('REQUESTED', 'CLEARED', 'VETOED') AND NEW.state = 'REQUESTED'
        AND NEW.generation = OLD.generation + 1)
  ) THEN
    RAISE EXCEPTION 'home.waitlist_deletion_intents state move is not permitted'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'waitlist_deletion_intents_state_move';
  END IF;
  -- the generation and the requested-at move only when the intent returns to REQUESTED at the next
  -- generation (a re-open of a veto, or a protocol reset of any open intent)
  IF (NEW.generation IS DISTINCT FROM OLD.generation OR NEW.requested_at IS DISTINCT FROM OLD.requested_at)
    AND NOT (NEW.state = 'REQUESTED' AND NEW.generation = OLD.generation + 1) THEN
    RAISE EXCEPTION 'home.waitlist_deletion_intents generation and requested_at move only on a re-open or reset'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'waitlist_deletion_intents_fields_fixed';
  END IF;
  -- the erasure cutoff only advances, and only on that same return to REQUESTED
  IF NEW.entries_cutoff_at IS DISTINCT FROM OLD.entries_cutoff_at
    AND NOT (NEW.state = 'REQUESTED' AND NEW.generation = OLD.generation + 1
             AND NEW.entries_cutoff_at > OLD.entries_cutoff_at) THEN
    RAISE EXCEPTION 'home.waitlist_deletion_intents entries_cutoff_at only advances, on a reset'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'waitlist_deletion_intents_cutoff_fixed';
  END IF;
  -- the window and the decision instant move only on a clearance or on the return to REQUESTED
  IF (NEW.window_ends_at IS DISTINCT FROM OLD.window_ends_at OR NEW.decided_at IS DISTINCT FROM OLD.decided_at)
    AND NOT ((OLD.state = 'REQUESTED' AND NEW.state = 'CLEARED')
             OR (NEW.state = 'REQUESTED' AND NEW.generation = OLD.generation + 1)) THEN
    RAISE EXCEPTION 'home.waitlist_deletion_intents window and decision instant move only on a clearance or a re-open'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'waitlist_deletion_intents_fields_fixed';
  END IF;
  IF NEW.state = 'REQUESTED' AND (NEW.window_ends_at IS NOT NULL OR NEW.decided_at IS NOT NULL) THEN
    RAISE EXCEPTION 'home.waitlist_deletion_intents a REQUESTED intent carries no window and no decision instant'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'waitlist_deletion_intents_fields_fixed';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER waitlist_deletion_intents_guard_update
  BEFORE UPDATE ON home.waitlist_deletion_intents
  FOR EACH ROW EXECUTE FUNCTION home.waitlist_deletion_intents_guard();

CREATE TRIGGER waitlist_deletion_intents_reject_delete
  BEFORE DELETE ON home.waitlist_deletion_intents
  FOR EACH ROW EXECUTE FUNCTION home.reject_append_only_change();
CREATE TRIGGER waitlist_deletion_intents_reject_truncate
  BEFORE TRUNCATE ON home.waitlist_deletion_intents
  FOR EACH STATEMENT EXECUTE FUNCTION home.reject_append_only_change();

COMMENT ON TABLE home.waitlist_deletion_intents IS
  'ADR-0017 tombstones of waitlist entries: why they are to be erased and where the veto-window protocol stands. Final once DELETED.';
