<<<<<<<< HEAD:platform/database/migrations/0187_commerce-refund-outside-records.sql
-- 0187_commerce-refund-outside-records.sql (FIX-COM-005; G-COM-005-40)
========
-- 0188_commerce-refund-outside-records.sql (FIX-COM-005; G-COM-005-40)
>>>>>>>> req/FIX-COM-005-refund-given-back-otherwise:platform/database/migrations/0188_commerce-refund-outside-records.sql
-- owner: commerce
--
-- Money of a refund that the payment provider did not pay out, and that was given back another way. One staff
-- member writes down the day, the amount and the reference; another one confirms exactly that record. Only then
-- does it count. A record that is wrong is withdrawn instead, and stays: it is decided once, one way or the other. Fixora moves no money by it: it keeps what people did outside the provider. Which way is
-- allowed is an owner's rule that is still open, so no way is named here.
-- The database holds that the two are different people, that a record is decided once, that all confirmed ones together
-- never go above the refund they are about, and that a refund recorded as paid gets no new one. Append only.
-- Only SQL valid on PostgreSQL 16 and 18.
--
-- Retention: deferred like every commerce record (OD-W6-14); the schema refuses DELETE and TRUNCATE.

CREATE TABLE commerce.refund_outside_records (
  id uuid PRIMARY KEY,
  refund_id uuid NOT NULL,
  payment_id uuid NOT NULL,
  currency text NOT NULL CONSTRAINT refund_outside_records_currency_check
    CHECK (currency ~ '^[A-Z]{3}$'),
  amount_minor bigint NOT NULL CONSTRAINT refund_outside_records_amount_minor_check
    CHECK (amount_minor BETWEEN 1 AND 9007199254740991),
  -- the day the customer got it, as staff wrote it down
  given_back_on date NOT NULL CONSTRAINT refund_outside_records_given_back_on_check
    CHECK (isfinite(given_back_on)),
  reference text NOT NULL CONSTRAINT refund_outside_records_reference_check
    CHECK (char_length(reference) BETWEEN 1 AND 100 AND reference = btrim(reference)),
  proposed_by_user_id uuid NOT NULL,
  proposed_at timestamptz NOT NULL CONSTRAINT refund_outside_records_proposed_at_check
    CHECK (isfinite(proposed_at)),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT refund_outside_records_currency_supported CHECK (currency IN ('USD')),
  CONSTRAINT refund_outside_records_refund_fkey FOREIGN KEY (refund_id, payment_id)
    REFERENCES commerce.refunds (id, payment_id),
  -- what a decision names
  CONSTRAINT refund_outside_records_named_key UNIQUE (id, refund_id, proposed_by_user_id)
);

CREATE INDEX refund_outside_records_refund_idx
  ON commerce.refund_outside_records (refund_id, proposed_at);
CREATE INDEX refund_outside_records_payment_idx ON commerce.refund_outside_records (payment_id);

CREATE TABLE commerce.refund_outside_decisions (
  record_id uuid PRIMARY KEY,
  refund_id uuid NOT NULL,
  proposed_by_user_id uuid NOT NULL,
  outcome text NOT NULL CONSTRAINT refund_outside_decisions_outcome_check
    CHECK (outcome IN ('CONFIRMED', 'WITHDRAWN')),
  decided_by_user_id uuid NOT NULL,
  -- from when a confirmed one counts, by the same clock as `refunds.requested_at`
  decided_at timestamptz NOT NULL CONSTRAINT refund_outside_decisions_decided_at_check
    CHECK (isfinite(decided_at)),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  -- whoever wrote it down may withdraw it, and never confirms it
  CONSTRAINT refund_outside_decisions_two_people_check
    CHECK (outcome = 'WITHDRAWN' OR decided_by_user_id <> proposed_by_user_id),
  CONSTRAINT refund_outside_decisions_record_fkey
    FOREIGN KEY (record_id, refund_id, proposed_by_user_id)
    REFERENCES commerce.refund_outside_records (id, refund_id, proposed_by_user_id)
);

CREATE INDEX refund_outside_decisions_refund_idx
  ON commerce.refund_outside_decisions (refund_id);

CREATE TRIGGER refund_outside_records_append_only
  BEFORE UPDATE OR DELETE ON commerce.refund_outside_records
  FOR EACH ROW EXECUTE FUNCTION commerce.reject_append_only_change();
CREATE TRIGGER refund_outside_records_no_truncate
  BEFORE TRUNCATE ON commerce.refund_outside_records
  FOR EACH STATEMENT EXECUTE FUNCTION commerce.reject_append_only_change();
CREATE TRIGGER refund_outside_decisions_append_only
  BEFORE UPDATE OR DELETE ON commerce.refund_outside_decisions
  FOR EACH ROW EXECUTE FUNCTION commerce.reject_append_only_change();
CREATE TRIGGER refund_outside_decisions_no_truncate
  BEFORE TRUNCATE ON commerce.refund_outside_decisions
  FOR EACH STATEMENT EXECUTE FUNCTION commerce.reject_append_only_change();

-- The refund's row is locked, so two confirmations at once are counted one after the other.
CREATE FUNCTION commerce.refund_outside_decisions_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  asked commerce.refunds%ROWTYPE;
  named commerce.refund_outside_records%ROWTYPE;
  confirmed numeric;
BEGIN
  IF NEW.outcome = 'WITHDRAWN' THEN
    RETURN NEW; -- it never counted, so nothing about the refund can refuse it
  END IF;
  SELECT * INTO asked FROM commerce.refunds WHERE id = NEW.refund_id FOR UPDATE;
  SELECT * INTO named FROM commerce.refund_outside_records WHERE id = NEW.record_id;
  IF asked.id IS NULL OR named.id IS NULL THEN
    RETURN NEW; -- the foreign key refuses it
  END IF;
  IF asked.status <> 'REQUESTED' THEN
    RAISE EXCEPTION 'commerce.refund_outside_decisions the refund is not one that is still owed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'refund_outside_decisions_owed';
  END IF;
  SELECT coalesce(sum(r.amount_minor), 0) INTO confirmed
    FROM commerce.refund_outside_decisions d
    JOIN commerce.refund_outside_records r ON r.id = d.record_id
   WHERE d.refund_id = NEW.refund_id AND d.outcome = 'CONFIRMED';
  IF named.currency <> asked.currency OR confirmed + named.amount_minor > asked.amount_minor THEN
    RAISE EXCEPTION 'commerce.refund_outside_decisions never more than the refund'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'refund_outside_decisions_amount';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER refund_outside_decisions_guard
  BEFORE INSERT ON commerce.refund_outside_decisions
  FOR EACH ROW EXECUTE FUNCTION commerce.refund_outside_decisions_guard();

COMMENT ON TABLE commerce.refund_outside_records IS 'CONFIDENTIAL: money of a refund that the payment provider did not pay out and that staff gave back another way, as one staff member wrote it down; it counts once another one confirmed it (append only).';
COMMENT ON COLUMN commerce.refund_outside_records.reference IS 'CONFIDENTIAL: what staff find that payment by outside Fixora; never logged.';
COMMENT ON COLUMN commerce.refund_outside_records.proposed_by_user_id IS 'CONFIDENTIAL: the staff member who wrote it down; never logged.';
COMMENT ON TABLE commerce.refund_outside_decisions IS 'CONFIDENTIAL: what became of a record of money given back another way: a second staff member confirmed it, or somebody withdrew it, and who (append only).';
COMMENT ON COLUMN commerce.refund_outside_decisions.proposed_by_user_id IS 'CONFIDENTIAL: the staff member who wrote the record down; never logged.';
COMMENT ON COLUMN commerce.refund_outside_decisions.decided_by_user_id IS 'CONFIDENTIAL: the staff member who confirmed or withdrew it; never logged.';
