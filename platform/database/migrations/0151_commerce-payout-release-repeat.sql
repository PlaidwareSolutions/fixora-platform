-- 0151_commerce-payout-release-repeat.sql (G-COM-005-9)
-- owner: commerce
--
-- A second staff member asks the provider again for a payout it was too busy to take or could not be
-- reached for (owner decision 2026-12-24, test money only; ADR-0019, amendment 2026-12-24, part A;
-- plan docs/implementation/G-COM-005-9-repeat-plan.md). Expand only: one new table and one new key on
-- an existing one. Only SQL valid on PostgreSQL 16 and 18.
--
-- 1. commerce.payout_release_intents: a key over the request and the person who asked it, so that a
--    repeat can name both together. No row changes.
-- 2. commerce.payout_release_repeats: one row for each repeat, recorded before the call. The call goes
--    out under the operation id of the release request it repeats, so amount, payee and provider are
--    read from that request and not copied. The database refuses a repeat by the person who released.
--    What was asked is fixed; the item and the result are each written once. While a repeat exists, its
--    result is the result of the release request; the request's own row does not change.
--
-- Retention: one deferred class (commerce-payout-release-repeat), blocked by OD-W6-14 like every
-- commerce record; the schema refuses DELETE and TRUNCATE.
ALTER TABLE commerce.payout_release_intents
  ADD CONSTRAINT payout_release_intents_releaser_key UNIQUE (operation_id, asked_by_user_id);

CREATE TABLE commerce.payout_release_repeats (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- the release request being repeated: the id the provider received the first time
  operation_id uuid NOT NULL,
  -- 1 for the first repeat of a request
  sequence_number integer NOT NULL CONSTRAINT payout_release_repeats_sequence_number_check
    CHECK (sequence_number >= 1),
  -- who released, held equal to the request's own person by the foreign key below
  released_by_user_id uuid NOT NULL,
  asked_by_user_id uuid NOT NULL,
  asked_at timestamptz NOT NULL CONSTRAINT payout_release_repeats_asked_at_check
    CHECK (isfinite(asked_at)),
  -- how often the call was sent before this repeat: it is this repeat's turn when one more is recorded
  after_attempt integer NOT NULL CONSTRAINT payout_release_repeats_after_attempt_check
    CHECK (after_attempt >= 1),
  resolution text CONSTRAINT payout_release_repeats_resolution_check
    CHECK (resolution IN ('APPLIED', 'RECONCILIATION')),
  resolved_at timestamptz,
  reconciliation_item_id uuid REFERENCES commerce.reconciliation_items (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT payout_release_repeats_sequence_key UNIQUE (operation_id, sequence_number),
  CONSTRAINT payout_release_repeats_release_fkey FOREIGN KEY (operation_id, released_by_user_id)
    REFERENCES commerce.payout_release_intents (operation_id, asked_by_user_id),
  CONSTRAINT payout_release_repeats_second_person_check CHECK (asked_by_user_id <> released_by_user_id),
  CONSTRAINT payout_release_repeats_resolution_shape_check CHECK (
    (resolution IS NULL) = (resolved_at IS NULL)
    AND (resolved_at IS NULL OR (isfinite(resolved_at) AND resolved_at >= asked_at))
    AND (resolution IS DISTINCT FROM 'RECONCILIATION' OR reconciliation_item_id IS NOT NULL)
  )
);

-- one repeat of a request at a time
CREATE UNIQUE INDEX payout_release_repeats_open_key ON commerce.payout_release_repeats (operation_id)
  WHERE resolution IS NULL;

CREATE FUNCTION commerce.payout_release_repeats_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    -- only a request that ended with a person can be repeated: an open one is still on its way, and
    -- an applied one moved the payout
    IF NOT EXISTS (
      SELECT 1 FROM commerce.payout_release_intents i
       WHERE i.operation_id = NEW.operation_id AND i.resolution = 'RECONCILIATION'
    ) THEN
      RAISE EXCEPTION 'commerce.payout_release_repeats only an ended request is repeated'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'payout_release_repeats_request_ended';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.operation_id IS DISTINCT FROM OLD.operation_id
    OR NEW.sequence_number IS DISTINCT FROM OLD.sequence_number
    OR NEW.released_by_user_id IS DISTINCT FROM OLD.released_by_user_id
    OR NEW.asked_by_user_id IS DISTINCT FROM OLD.asked_by_user_id
    OR NEW.asked_at IS DISTINCT FROM OLD.asked_at
    OR NEW.after_attempt IS DISTINCT FROM OLD.after_attempt
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'commerce.payout_release_repeats what was asked is fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payout_release_repeats_ask_fixed';
  END IF;
  IF OLD.resolution IS NOT NULL THEN
    RAISE EXCEPTION 'commerce.payout_release_repeats a resolution is written once'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payout_release_repeats_resolved_fixed';
  END IF;
  IF OLD.reconciliation_item_id IS NOT NULL
    AND NEW.reconciliation_item_id IS DISTINCT FROM OLD.reconciliation_item_id THEN
    RAISE EXCEPTION 'commerce.payout_release_repeats the reconciliation item is linked once'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payout_release_repeats_item_fixed';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER payout_release_repeats_guard_write
  BEFORE INSERT OR UPDATE ON commerce.payout_release_repeats
  FOR EACH ROW EXECUTE FUNCTION commerce.payout_release_repeats_guard();

CREATE TRIGGER payout_release_repeats_no_delete
  BEFORE DELETE ON commerce.payout_release_repeats
  FOR EACH ROW EXECUTE FUNCTION commerce.reject_delete();

CREATE TRIGGER payout_release_repeats_no_truncate
  BEFORE TRUNCATE ON commerce.payout_release_repeats
  FOR EACH STATEMENT EXECUTE FUNCTION commerce.reject_delete();

COMMENT ON TABLE commerce.payout_release_repeats IS 'CONFIDENTIAL: a second staff member''s request to send a payout release again that the provider did not take, recorded before the call under the same operation id; the ask is fixed, the result written once.';
COMMENT ON COLUMN commerce.payout_release_repeats.released_by_user_id IS 'CONFIDENTIAL: the person whose release is repeated; never logged.';
COMMENT ON COLUMN commerce.payout_release_repeats.asked_by_user_id IS 'CONFIDENTIAL: the person who asked for the repeat, never the one who released; never logged.';
