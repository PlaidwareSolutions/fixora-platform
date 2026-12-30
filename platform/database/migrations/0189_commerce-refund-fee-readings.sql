-- 0189_commerce-refund-fee-readings.sql (FIX-COM-005; G-COM-005-41)
-- owner: commerce
--
-- Fixora's fee of a charge as the payment provider showed it when a staff member checked a refund: what was
-- taken, and what went back to the company with refunds. A refund that fails later does not have to bring its
-- share back, so the provider's own numbers are kept. Fixora moves no money by them and never works them out.
-- A check without a row: the provider did not say it. Append only. Only SQL valid on PostgreSQL 16 and 18.
--
-- Retention: deferred like every commerce record (OD-W6-14); the schema refuses DELETE and TRUNCATE.

CREATE TABLE commerce.refund_fee_readings (
  -- the check it was read with: its payment, who asked, and when
  refund_check_id bigint PRIMARY KEY REFERENCES commerce.refund_checks (id),
  currency text NOT NULL CONSTRAINT refund_fee_readings_currency_check
    CHECK (currency ~ '^[A-Z]{3}$'),
  taken_minor bigint NOT NULL CONSTRAINT refund_fee_readings_taken_minor_check
    CHECK (taken_minor BETWEEN 0 AND 9007199254740991),
  returned_minor bigint NOT NULL CONSTRAINT refund_fee_readings_returned_minor_check
    CHECK (returned_minor BETWEEN 0 AND 9007199254740991),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT refund_fee_readings_currency_supported CHECK (currency IN ('USD')),
  CONSTRAINT refund_fee_readings_returned_within CHECK (returned_minor <= taken_minor)
);

CREATE TRIGGER refund_fee_readings_append_only
  BEFORE UPDATE OR DELETE ON commerce.refund_fee_readings
  FOR EACH ROW EXECUTE FUNCTION commerce.reject_append_only_change();
CREATE TRIGGER refund_fee_readings_no_truncate
  BEFORE TRUNCATE ON commerce.refund_fee_readings
  FOR EACH STATEMENT EXECUTE FUNCTION commerce.reject_append_only_change();

COMMENT ON TABLE commerce.refund_fee_readings IS 'CONFIDENTIAL: Fixora''s fee of a charge as the payment provider showed it when staff checked a refund: what was taken and what went back to the company (append only).';
