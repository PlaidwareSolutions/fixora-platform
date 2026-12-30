-- 0187_commerce-found-refund-take-backs.sql (FIX-COM-005; G-COM-005-42)
-- owner: commerce
--
-- A refund that Fixora never asked for, that two people recorded from the payment provider's list (0186), and that
-- failed at the provider afterwards. One staff member asks for the whole list again; it shows exactly that refund
-- as failed (`found_refund_looks`). Another one, who is not the person who recorded it either, confirms that look.
-- Only then does the refund leave COMPLETED. It has no request that could be sent again, so it is FAILED for good:
-- it gives nothing back and counts against nothing. A list that no longer has the refund proves nothing and takes
-- nothing back. The database holds who may not confirm, that the look showed it as failed, and that it is taken
-- back once. Append only. No existing row changes, but that every look gets an id of its own.
-- Only SQL valid on PostgreSQL 16 and 18.
--
-- Retention: deferred like every commerce record (OD-W6-14); the schema refuses DELETE and TRUNCATE.

-- what a take-back names
ALTER TABLE commerce.found_refund_looks
  ADD COLUMN id uuid NOT NULL DEFAULT gen_random_uuid(),
  ADD CONSTRAINT found_refund_looks_id_key UNIQUE (id),
  ADD CONSTRAINT found_refund_looks_named_key
    UNIQUE (id, refund_id, payment_id, read_by_user_id, shown);
-- NOT_FAILED: one whose record was taken back is listed as paid, or as on its way, once more
ALTER TABLE commerce.found_refund_looks
  DROP CONSTRAINT found_refund_looks_shown_check,
  ADD CONSTRAINT found_refund_looks_shown_check
    CHECK (shown IN ('FAILED', 'MISSING', 'OTHERWISE', 'NOT_FAILED'));
ALTER TABLE commerce.found_refund_records
  ADD CONSTRAINT found_refund_records_person_key UNIQUE (refund_id, confirmed_by_user_id);

CREATE TABLE commerce.found_refund_take_backs (
  refund_id uuid PRIMARY KEY,
  found_refund_look_id uuid NOT NULL,
  payment_id uuid NOT NULL,
  read_by_user_id uuid NOT NULL,
  recorded_by_user_id uuid NOT NULL,
  confirmed_by_user_id uuid NOT NULL,
  shown text NOT NULL CONSTRAINT found_refund_take_backs_shown_check CHECK (shown = 'FAILED'),
  -- the completion that was taken back, and since when it counts no more, by the clock of `refunds.requested_at`
  completed_at timestamptz NOT NULL,
  taken_back_at timestamptz NOT NULL,
  confirmed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT found_refund_take_backs_other_person_check
    CHECK (confirmed_by_user_id <> read_by_user_id AND confirmed_by_user_id <> recorded_by_user_id),
  CONSTRAINT found_refund_take_backs_order_check CHECK (taken_back_at >= completed_at),
  CONSTRAINT found_refund_take_backs_look_fkey
    FOREIGN KEY (found_refund_look_id, refund_id, payment_id, read_by_user_id, shown)
    REFERENCES commerce.found_refund_looks (id, refund_id, payment_id, read_by_user_id, shown),
  CONSTRAINT found_refund_take_backs_record_fkey FOREIGN KEY (refund_id, recorded_by_user_id)
    REFERENCES commerce.found_refund_records (refund_id, confirmed_by_user_id)
);

CREATE TRIGGER found_refund_take_backs_append_only
  BEFORE UPDATE OR DELETE ON commerce.found_refund_take_backs
  FOR EACH ROW EXECUTE FUNCTION commerce.reject_append_only_change();
CREATE TRIGGER found_refund_take_backs_no_truncate
  BEFORE TRUNCATE ON commerce.found_refund_take_backs
  FOR EACH STATEMENT EXECUTE FUNCTION commerce.reject_append_only_change();

COMMENT ON TABLE commerce.found_refund_take_backs IS 'CONFIDENTIAL: a refund recorded from the payment provider''s list that failed there afterwards: by which look the record was taken back, and who looked, who had recorded it and who confirmed (append only).';
COMMENT ON COLUMN commerce.found_refund_take_backs.read_by_user_id IS 'CONFIDENTIAL: the staff member who asked for the list; never logged.';
COMMENT ON COLUMN commerce.found_refund_take_backs.recorded_by_user_id IS 'CONFIDENTIAL: the staff member who had recorded the refund; never logged.';
COMMENT ON COLUMN commerce.found_refund_take_backs.confirmed_by_user_id IS 'CONFIDENTIAL: the staff member who confirmed it; never logged.';

-- As in 0184, and: a completed refund that was recorded from the provider's list goes to FAILED, only when exactly
-- this completion was taken back, and stays there.
CREATE OR REPLACE FUNCTION commerce.refunds_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.payment_id IS DISTINCT FROM OLD.payment_id
    OR NEW.currency IS DISTINCT FROM OLD.currency
    OR NEW.amount_minor IS DISTINCT FROM OLD.amount_minor
    OR NEW.requested_at IS DISTINCT FROM OLD.requested_at
    OR NEW.replaces_refund_id IS DISTINCT FROM OLD.replaces_refund_id
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'commerce.refunds the request is fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'refunds_identity_fixed';
  END IF;
  IF OLD.status = 'COMPLETED' AND NOT (
    (NEW.status = 'REQUESTED' AND EXISTS (
      SELECT 1 FROM commerce.refund_take_backs t
       WHERE t.refund_id = OLD.id AND t.completed_at = OLD.completed_at))
    OR (NEW.status = 'FAILED' AND EXISTS (
      SELECT 1 FROM commerce.found_refund_take_backs t
       WHERE t.refund_id = OLD.id AND t.completed_at = OLD.completed_at
         AND t.taken_back_at = NEW.failed_at))
  ) THEN
    RAISE EXCEPTION 'commerce.refunds a completed refund stays completed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'refunds_completed_fixed';
  END IF;
  IF OLD.status = 'FAILED' AND (NEW.status <> 'REQUESTED' OR EXISTS (
    SELECT 1 FROM commerce.found_refund_take_backs t WHERE t.refund_id = OLD.id
  )) THEN
    RAISE EXCEPTION 'commerce.refunds a failed refund only goes back to requested'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'refunds_failed_fixed';
  END IF;
  IF OLD.provider_reference IS NOT NULL
    AND NEW.provider_reference IS DISTINCT FROM OLD.provider_reference THEN
    RAISE EXCEPTION 'commerce.refunds the provider reference is written once'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'refunds_provider_reference_fixed';
  END IF;
  RETURN NEW;
END;
$$;
