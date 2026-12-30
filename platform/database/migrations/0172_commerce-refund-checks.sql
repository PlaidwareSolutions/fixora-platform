-- 0172_commerce-refund-checks.sql (FIX-COM-005 box 2; G-COM-005-13 point 5, G-COM-002-23)
-- owner: commerce
--
-- What the payment provider showed when a staff member asked about a refund that did not go through: that
-- request itself, and every refund of its payment. A new refund of the payment is sent only after such a
-- check was clear; when the outcome was ever in doubt, another person than the one who checked asks for it.
-- Append only: a later check never changes an earlier one. Only SQL valid on PostgreSQL 16 and 18.
--
-- Retention: deferred like every commerce record (OD-W6-14); the schema refuses DELETE and TRUNCATE.

CREATE TABLE commerce.refund_checks (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  -- the kept read of the request at the provider, by reference (platform.payment_closed_call_reads);
  -- none when only the list was read, for a refund that is recorded as paid
  provider_read_id uuid CONSTRAINT refund_checks_read_key UNIQUE,
  payment_id uuid NOT NULL REFERENCES commerce.payments (id),
  operation_id uuid NOT NULL REFERENCES commerce.provider_call_intents (operation_id),
  read_by_user_id uuid NOT NULL,
  -- true: this refund was not paid, and the provider's list agrees with Fixora's records
  clear boolean NOT NULL,
  -- the provider's list beside Fixora's records, without the refund the read itself found
  refunds_shown text NOT NULL CONSTRAINT refund_checks_refunds_shown_check
    CHECK (refunds_shown IN ('AS_RECORDED', 'DIFFERENT', 'NOT_WHOLE')),
  -- the database's clock, before the provider was asked
  started_at timestamptz NOT NULL CONSTRAINT refund_checks_started_at_check
    CHECK (isfinite(started_at)),
  -- when it was kept: a later check that is to replace this one begins after it
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT refund_checks_clear_check
    CHECK (NOT clear OR (refunds_shown = 'AS_RECORDED' AND provider_read_id IS NOT NULL))
);

CREATE INDEX refund_checks_payment_idx ON commerce.refund_checks (payment_id, id);
CREATE INDEX refund_checks_operation_idx ON commerce.refund_checks (operation_id);

CREATE TRIGGER refund_checks_append_only
  BEFORE UPDATE OR DELETE ON commerce.refund_checks
  FOR EACH ROW EXECUTE FUNCTION commerce.reject_append_only_change();

CREATE TRIGGER refund_checks_no_truncate
  BEFORE TRUNCATE ON commerce.refund_checks
  FOR EACH STATEMENT EXECUTE FUNCTION commerce.reject_append_only_change();

COMMENT ON TABLE commerce.refund_checks IS 'CONFIDENTIAL: what the payment provider showed when a staff member asked about a refund that did not go through: whether it agreed with Fixora''s records, who asked and when (append only).';
COMMENT ON COLUMN commerce.refund_checks.read_by_user_id IS 'CONFIDENTIAL: the staff member who asked for the read; never logged.';
