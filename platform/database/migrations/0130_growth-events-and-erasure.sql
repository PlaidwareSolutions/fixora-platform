-- 0130_growth-events-and-erasure.sql (FIX-GROW-004 Part A)
-- owner: growth
--
-- Account erasure for Growth (FIX-GROW-004 plan D-8; ADR-0017; FD-14 statements 2 and 3). Expand
-- only: one new table with its guards, and the delete guards of three tables replaced by a guard that
-- admits exactly the ADR-0017 erasure path. No row is touched and nothing is deleted by this
-- migration. Only SQL valid on PostgreSQL 16 and 18. The events themselves need no table: they are
-- written to platform.outbox_events in the transaction of their state change.
--
-- growth.erasure_intents is the Growth tombstone of a user's account erasure. It follows the
-- account's own intent (identity.deletion_intents, by bare id: no cross-schema reference) and Trust &
-- Risk's answer to it. What the guards hold (the FIX-ENG-004 shape, migration 0066): a new tombstone
-- is REQUESTED, with no window, decision or deletion instant (erasure_intents_insert_guard); phase
-- moves only REQUESTED -> CLEARED | VETOED, CLEARED -> DELETED | VETOED and VETOED -> REQUESTED on a
-- higher generation; DELETED is final; the identity columns, and the account intent once set, are
-- fixed; erasable_from (the end of the veto window as Trust & Risk computed it from its decided
-- policy value, never a literal here) is written only by the move into CLEARED and cleared only by a
-- re-open, and decided_at only by a decision or a re-open. No intent row is ever deleted. At most one
-- open intent per user. The column is named phase (not state): it is not a section 5 machine.
--
-- The campaign recipients, their attributions and the lifecycle states of a user may be deleted
-- only while an erasure intent of that user is CLEARED and past its window, or DELETED (a row that
-- slipped in after the erasure is removed by the pass's re-sweep): the guard below checks it in the
-- deleting transaction, so no other code path, and no hand edit, can delete a row of anyone else.
-- Attributions stay append only for UPDATE. TRUNCATE stays refused everywhere. The staff columns of
-- campaigns and campaign versions (created_by, validated_by, approved_by) are kept: they refer to a
-- staff user by internal id alone, which Customer & Identity's erasure makes anonymous (FD-14
-- statement 3; plan D-9).

-- 1. Erasure intents -----------------------------------------------------------------------------

CREATE TABLE growth.erasure_intents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Customer & Identity user: by reference
  user_id uuid NOT NULL,
  -- the account's intent (identity.deletion_intents) this one follows: by reference, set once known
  account_intent_id uuid,
  generation integer NOT NULL DEFAULT 1 CONSTRAINT erasure_intents_generation_check CHECK (generation >= 1),
  phase text NOT NULL DEFAULT 'REQUESTED' CONSTRAINT erasure_intents_phase_check
    CHECK (phase IN ('REQUESTED', 'CLEARED', 'VETOED', 'DELETED')),
  requested_at timestamptz NOT NULL CONSTRAINT erasure_intents_requested_at_check
    CHECK (isfinite(requested_at)),
  erasable_from timestamptz,
  decided_at timestamptz,
  deleted_at timestamptz,
  version integer NOT NULL DEFAULT 1 CONSTRAINT erasure_intents_version_check CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT erasure_intents_cleared_window_check
    CHECK (phase <> 'CLEARED' OR (erasable_from IS NOT NULL AND decided_at IS NOT NULL
      AND account_intent_id IS NOT NULL)),
  CONSTRAINT erasure_intents_deleted_check CHECK ((phase = 'DELETED') = (deleted_at IS NOT NULL))
);

CREATE UNIQUE INDEX erasure_intents_open_user_key
  ON growth.erasure_intents (user_id) WHERE phase <> 'DELETED';
CREATE UNIQUE INDEX erasure_intents_account_intent_key
  ON growth.erasure_intents (account_intent_id) WHERE account_intent_id IS NOT NULL;
CREATE INDEX erasure_intents_cleared_window_idx
  ON growth.erasure_intents (erasable_from) WHERE phase = 'CLEARED';
CREATE INDEX erasure_intents_deleted_idx
  ON growth.erasure_intents (deleted_at) WHERE phase = 'DELETED';

CREATE FUNCTION growth.erasure_intents_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.user_id IS DISTINCT FROM OLD.user_id
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
    OR (OLD.account_intent_id IS NOT NULL
      AND NEW.account_intent_id IS DISTINCT FROM OLD.account_intent_id) THEN
    RAISE EXCEPTION 'growth.erasure_intents identity columns are fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'erasure_intents_identity_fixed';
  END IF;
  IF OLD.phase = 'DELETED' THEN
    RAISE EXCEPTION 'growth.erasure_intents rows are final once DELETED'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'erasure_intents_final';
  END IF;
  IF NOT (
    OLD.phase = NEW.phase
    OR (OLD.phase = 'REQUESTED' AND NEW.phase IN ('CLEARED', 'VETOED'))
    OR (OLD.phase = 'CLEARED' AND NEW.phase IN ('DELETED', 'VETOED'))
    OR (OLD.phase = 'VETOED' AND NEW.phase = 'REQUESTED' AND NEW.generation > OLD.generation)
  ) THEN
    RAISE EXCEPTION 'growth.erasure_intents phase move is not permitted'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'erasure_intents_phase_move';
  END IF;
  IF NEW.generation < OLD.generation THEN
    RAISE EXCEPTION 'growth.erasure_intents generation only grows'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'erasure_intents_generation_order';
  END IF;
  IF NEW.erasable_from IS DISTINCT FROM OLD.erasable_from
    AND NOT ((OLD.phase = 'REQUESTED' AND NEW.phase = 'CLEARED')
             OR (OLD.phase = 'VETOED' AND NEW.phase = 'REQUESTED')) THEN
    RAISE EXCEPTION 'growth.erasure_intents erasable_from moves only on a clearance or a re-open'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'erasure_intents_fields_fixed';
  END IF;
  IF NEW.decided_at IS DISTINCT FROM OLD.decided_at
    AND NOT ((OLD.phase = 'REQUESTED' AND NEW.phase IN ('CLEARED', 'VETOED'))
             OR (OLD.phase = 'CLEARED' AND NEW.phase = 'VETOED')
             OR (OLD.phase = 'VETOED' AND NEW.phase = 'REQUESTED')) THEN
    RAISE EXCEPTION 'growth.erasure_intents decided_at moves only on a decision or a re-open'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'erasure_intents_fields_fixed';
  END IF;
  IF NEW.phase = 'REQUESTED' AND (NEW.erasable_from IS NOT NULL OR NEW.decided_at IS NOT NULL) THEN
    RAISE EXCEPTION 'growth.erasure_intents a REQUESTED intent carries no window and no decision'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'erasure_intents_fields_fixed';
  END IF;
  RETURN NEW;
END;
$$;

-- a tombstone is born REQUESTED; nothing can be inserted already cleared or deleted
CREATE FUNCTION growth.erasure_intents_insert_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.phase <> 'REQUESTED' OR NEW.erasable_from IS NOT NULL OR NEW.decided_at IS NOT NULL
    OR NEW.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'growth.erasure_intents a new intent is REQUESTED with no window, decision or deletion'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'erasure_intents_insert_requested';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER erasure_intents_guard_insert
  BEFORE INSERT ON growth.erasure_intents
  FOR EACH ROW EXECUTE FUNCTION growth.erasure_intents_insert_guard();
CREATE TRIGGER erasure_intents_guard_update
  BEFORE UPDATE ON growth.erasure_intents
  FOR EACH ROW EXECUTE FUNCTION growth.erasure_intents_guard();
CREATE TRIGGER erasure_intents_no_delete
  BEFORE DELETE ON growth.erasure_intents
  FOR EACH ROW EXECUTE FUNCTION growth.reject_delete();
CREATE TRIGGER erasure_intents_no_truncate
  BEFORE TRUNCATE ON growth.erasure_intents
  FOR EACH STATEMENT EXECUTE FUNCTION growth.reject_delete();

COMMENT ON TABLE growth.erasure_intents IS 'CONFIDENTIAL: ADR-0017 tombstones of a user''s account erasure as Growth follows it; final once DELETED; never deleted.';
COMMENT ON COLUMN growth.erasure_intents.user_id IS 'CONFIDENTIAL: the Customer & Identity user whose growth records are to be erased; never logged.';
COMMENT ON COLUMN growth.erasure_intents.account_intent_id IS 'INTERNAL: the Customer & Identity deletion intent this tombstone follows (a bare id); never logged.';
COMMENT ON FUNCTION growth.erasure_intents_guard() IS 'FIX-GROW-004 D-8: the phase moves of an erasure intent (the FIX-ENG-004 shape).';
COMMENT ON FUNCTION growth.erasure_intents_insert_guard() IS 'FIX-GROW-004 D-8: a new erasure intent is REQUESTED with no window, decision or deletion instant.';

-- 2. Deletes admitted only on the erasure path ---------------------------------------------------

-- A row of the user may be deleted only while that user has a CLEARED intent past its window, or a
-- DELETED one (the re-sweep).
CREATE FUNCTION growth.is_erasable_user(subject uuid) RETURNS boolean
LANGUAGE sql STABLE
AS $$
  SELECT EXISTS (
    SELECT 1 FROM growth.erasure_intents i
     WHERE i.user_id = subject
       AND ((i.phase = 'CLEARED' AND i.erasable_from <= now()) OR i.phase = 'DELETED')
  );
$$;

CREATE FUNCTION growth.reject_delete_unless_erased() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  subject uuid;
BEGIN
  IF TG_TABLE_NAME = 'campaign_recipients' THEN
    subject := OLD.recipient_user_id;
  ELSIF TG_TABLE_NAME = 'attributions' THEN
    SELECT r.recipient_user_id INTO subject
      FROM growth.campaign_recipients r WHERE r.id = OLD.campaign_recipient_id;
  ELSIF TG_TABLE_NAME = 'lifecycle_states' THEN
    subject := OLD.user_id;
  END IF;
  IF subject IS NULL OR NOT growth.is_erasable_user(subject) THEN
    RAISE EXCEPTION '%.% rows are deleted only by account erasure: % is not permitted', TG_TABLE_SCHEMA, TG_TABLE_NAME, TG_OP
      USING ERRCODE = 'check_violation', CONSTRAINT = TG_TABLE_NAME || '_no_delete';
  END IF;
  RETURN OLD;
END;
$$;

DROP TRIGGER campaign_recipients_no_delete ON growth.campaign_recipients;
CREATE TRIGGER campaign_recipients_no_delete
  BEFORE DELETE ON growth.campaign_recipients
  FOR EACH ROW EXECUTE FUNCTION growth.reject_delete_unless_erased();

DROP TRIGGER lifecycle_states_no_delete ON growth.lifecycle_states;
CREATE TRIGGER lifecycle_states_no_delete
  BEFORE DELETE ON growth.lifecycle_states
  FOR EACH ROW EXECUTE FUNCTION growth.reject_delete_unless_erased();

-- attributions stay append only for UPDATE; a DELETE is admitted on the erasure path alone
DROP TRIGGER attributions_append_only ON growth.attributions;
CREATE TRIGGER attributions_append_only
  BEFORE UPDATE ON growth.attributions
  FOR EACH ROW EXECUTE FUNCTION growth.reject_append_only_change();
CREATE TRIGGER attributions_no_delete
  BEFORE DELETE ON growth.attributions
  FOR EACH ROW EXECUTE FUNCTION growth.reject_delete_unless_erased();

COMMENT ON FUNCTION growth.is_erasable_user(uuid) IS 'FIX-GROW-004 D-8: whether the user has a CLEARED erasure intent past its veto window, or a DELETED one (ADR-0017).';
COMMENT ON FUNCTION growth.reject_delete_unless_erased() IS 'FIX-GROW-004 D-8: a row is deleted only on the ADR-0017 erasure path (reuses the _no_delete constraint names).';
