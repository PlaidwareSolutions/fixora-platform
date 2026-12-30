-- 0183_commerce-refund-confirmations.sql (FIX-COM-005 boxes 2 and 4; G-COM-005-17, G-COM-005-20)
-- owner: commerce
--
-- A refund that the payment provider paid for another amount than Fixora asked for, or about which its record
-- and what it said before do not agree. One staff member asks the provider (`refund_checks`), another one
-- confirms exactly that read. The amount kept here is what the provider really gave back: from then on it is
-- what counts of that refund. The amount that was asked for stays on the refund. The database holds that two
-- different people did it, and that a refund is confirmed once. Append only.
-- The platform keeps the shown amount with the read, in `payment_closed_call_charges` (0170), as for a charge.
-- Only SQL valid on PostgreSQL 16 and 18.
--
-- Retention: deferred like every commerce record (OD-W6-14); the schema refuses DELETE and TRUNCATE.

-- what a confirmation names
ALTER TABLE commerce.refund_checks
  ADD CONSTRAINT refund_checks_named_key UNIQUE (provider_read_id, payment_id, read_by_user_id);

CREATE TABLE commerce.refund_confirmations (
  refund_id uuid PRIMARY KEY,
  payment_id uuid NOT NULL,
  provider_read_id uuid NOT NULL,
  read_by_user_id uuid NOT NULL,
  confirmed_by_user_id uuid NOT NULL CONSTRAINT refund_confirmations_two_people_check
    CHECK (confirmed_by_user_id <> read_by_user_id),
  currency text NOT NULL CONSTRAINT refund_confirmations_currency_check
    CHECK (currency ~ '^[A-Z]{3}$'),
  amount_minor bigint NOT NULL CONSTRAINT refund_confirmations_amount_minor_check
    CHECK (amount_minor BETWEEN 1 AND 9007199254740991),
  confirmed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT refund_confirmations_currency_supported CHECK (currency IN ('USD')),
  CONSTRAINT refund_confirmations_refund_fkey FOREIGN KEY (refund_id, payment_id)
    REFERENCES commerce.refunds (id, payment_id),
  CONSTRAINT refund_confirmations_read_fkey
    FOREIGN KEY (provider_read_id, payment_id, read_by_user_id)
    REFERENCES commerce.refund_checks (provider_read_id, payment_id, read_by_user_id)
);

CREATE TRIGGER refund_confirmations_append_only
  BEFORE UPDATE OR DELETE ON commerce.refund_confirmations
  FOR EACH ROW EXECUTE FUNCTION commerce.reject_append_only_change();

CREATE TRIGGER refund_confirmations_no_truncate
  BEFORE TRUNCATE ON commerce.refund_confirmations
  FOR EACH STATEMENT EXECUTE FUNCTION commerce.reject_append_only_change();

COMMENT ON TABLE commerce.refund_confirmations IS 'CONFIDENTIAL: what the payment provider really gave back for a refund that two staff members settled, by which read, and who they are (append only).';
COMMENT ON COLUMN commerce.refund_confirmations.read_by_user_id IS 'CONFIDENTIAL: the staff member who asked for the read; never logged.';
COMMENT ON COLUMN commerce.refund_confirmations.confirmed_by_user_id IS 'CONFIDENTIAL: the staff member who confirmed it; never logged.';
