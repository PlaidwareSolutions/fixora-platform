-- 0184_commerce-refund-take-backs.sql (FIX-COM-005; G-COM-005-37)
-- owner: commerce
--
-- A refund that was recorded as paid and that failed at the payment provider afterwards, so the customer never
-- got the money. One staff member asks the provider (`refund_checks`), another one confirms exactly that read.
-- Only then does the refund leave COMPLETED: it is asked for but not paid, as one the provider declined. A
-- report of the provider alone changes nothing. Kept here: which completion was taken back, by which read, and
-- who the two people are. The database holds that they are two, and that nothing else takes a completion back.
-- A refund that is paid after all is completed again by a confirmation of its own, so a refund may have more
-- than one of both. Append only. No existing row changes.
-- Only SQL valid on PostgreSQL 16 and 18.
--
-- Retention: deferred like every commerce record (OD-W6-14); the schema refuses DELETE and TRUNCATE.

CREATE TABLE commerce.refund_take_backs (
  provider_read_id uuid PRIMARY KEY,
  refund_id uuid NOT NULL,
  payment_id uuid NOT NULL,
  operation_id uuid NOT NULL REFERENCES commerce.provider_call_intents (operation_id),
  read_by_user_id uuid NOT NULL,
  confirmed_by_user_id uuid NOT NULL CONSTRAINT refund_take_backs_two_people_check
    CHECK (confirmed_by_user_id <> read_by_user_id),
  -- the completion that was taken back
  completed_at timestamptz NOT NULL,
  -- since when it is owed again, by the same clock as `refunds.requested_at`
  taken_back_at timestamptz NOT NULL,
  -- when the provider was asked: what it reported before this no longer says that the refund was paid
  read_at timestamptz NOT NULL CONSTRAINT refund_take_backs_read_at_check CHECK (isfinite(read_at)),
  confirmed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT refund_take_backs_order_check CHECK (taken_back_at >= completed_at),
  CONSTRAINT refund_take_backs_refund_fkey FOREIGN KEY (refund_id, payment_id)
    REFERENCES commerce.refunds (id, payment_id),
  CONSTRAINT refund_take_backs_read_fkey
    FOREIGN KEY (provider_read_id, payment_id, read_by_user_id)
    REFERENCES commerce.refund_checks (provider_read_id, payment_id, read_by_user_id)
);

CREATE INDEX refund_take_backs_operation_idx ON commerce.refund_take_backs (operation_id);
CREATE INDEX refund_take_backs_refund_idx ON commerce.refund_take_backs (refund_id);

CREATE TRIGGER refund_take_backs_append_only
  BEFORE UPDATE OR DELETE ON commerce.refund_take_backs
  FOR EACH ROW EXECUTE FUNCTION commerce.reject_append_only_change();

CREATE TRIGGER refund_take_backs_no_truncate
  BEFORE TRUNCATE ON commerce.refund_take_backs
  FOR EACH STATEMENT EXECUTE FUNCTION commerce.reject_append_only_change();

COMMENT ON TABLE commerce.refund_take_backs IS 'CONFIDENTIAL: a refund recorded as paid that failed at the payment provider afterwards: by which read two staff members took the record back, and who they are (append only).';
COMMENT ON COLUMN commerce.refund_take_backs.read_by_user_id IS 'CONFIDENTIAL: the staff member who asked for the read; never logged.';
COMMENT ON COLUMN commerce.refund_take_backs.confirmed_by_user_id IS 'CONFIDENTIAL: the staff member who confirmed it; never logged.';

-- a refund completed again by two people has a confirmation for each time; the newest one counts
ALTER TABLE commerce.refund_confirmations
  DROP CONSTRAINT refund_confirmations_pkey,
  ADD CONSTRAINT refund_confirmations_pkey PRIMARY KEY (provider_read_id);
CREATE INDEX refund_confirmations_refund_idx ON commerce.refund_confirmations (refund_id);

-- As in 0154, and: a completed refund only goes back to REQUESTED, and only when two people took exactly this
-- completion back.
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
  IF OLD.status = 'COMPLETED' AND (NEW.status <> 'REQUESTED' OR NOT EXISTS (
    SELECT 1 FROM commerce.refund_take_backs t
     WHERE t.refund_id = OLD.id AND t.completed_at = OLD.completed_at
  )) THEN
    RAISE EXCEPTION 'commerce.refunds a completed refund stays completed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'refunds_completed_fixed';
  END IF;
  IF OLD.status = 'FAILED' AND NEW.status <> 'REQUESTED' THEN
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

COMMENT ON TABLE commerce.refunds IS 'CONFIDENTIAL: a refund of a payment; the request is fixed; it completes, and only two staff members take a completion back that failed at the provider afterwards; one the provider declined may be marked failed and replaced once (no reason column: the reason is audited, OD-W6-08).';
