-- 0179_commerce-payee-status-readings.sql (G-COM-002-7; a provisional number until landing)
-- owner: commerce
--
-- A company may be charged for and paid out only on what the payment provider itself last said about its
-- account. The recorded account reference (migration 0117) no longer says that a company is active.
--
-- 1. commerce.payee_status_readings: one answer of the provider about one company's account, and when it
--    was asked for. The reading asked for last counts, and only for a short time (an engineering constant
--    of Commerce). A question without an answer writes no row, so it never replaces an earlier answer.
-- 2. commerce.payee_status_items: which company an item of kind PAYEE_NOT_READY is about. Such an item names no
--    payment and no payout. Commerce opens at most one at a time per company, under an advisory lock.
--
-- Expand only: two new tables. Append only. Only SQL valid on PostgreSQL 16 and 18.
-- Retention: deferred like every commerce record (OD-W6-14); the schema refuses DELETE and TRUNCATE.

CREATE TABLE commerce.payee_status_readings (
  id uuid PRIMARY KEY,
  payee_provider_reference_id uuid NOT NULL REFERENCES commerce.payee_provider_references (id),
  -- the status in the words of the payments port; only ACTIVE ever allows anything
  status text NOT NULL CONSTRAINT payee_status_readings_status_check
    CHECK (status IN ('PENDING', 'ACTIVE', 'RESTRICTED', 'AUTOMATIC_PAYOUTS')),
  -- the database's clock, before the provider was asked
  asked_at timestamptz NOT NULL CONSTRAINT payee_status_readings_asked_at_check
    CHECK (isfinite(asked_at)),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX payee_status_readings_latest_idx
  ON commerce.payee_status_readings (payee_provider_reference_id, asked_at DESC);

CREATE TRIGGER payee_status_readings_append_only
  BEFORE UPDATE OR DELETE ON commerce.payee_status_readings
  FOR EACH ROW EXECUTE FUNCTION commerce.reject_append_only_change();

CREATE TRIGGER payee_status_readings_no_truncate
  BEFORE TRUNCATE ON commerce.payee_status_readings
  FOR EACH STATEMENT EXECUTE FUNCTION commerce.reject_append_only_change();

CREATE TABLE commerce.payee_status_items (
  reconciliation_item_id uuid PRIMARY KEY REFERENCES commerce.reconciliation_items (id),
  -- the contractor company (FD-11), a Customer & Identity organization: by reference
  payee_organization_id uuid NOT NULL,
  provider text NOT NULL CONSTRAINT payee_status_items_provider_check
    CHECK (provider ~ '^[a-z][a-z0-9-]{0,31}$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX payee_status_items_payee_idx
  ON commerce.payee_status_items (payee_organization_id, provider);

CREATE TRIGGER payee_status_items_append_only
  BEFORE UPDATE OR DELETE ON commerce.payee_status_items
  FOR EACH ROW EXECUTE FUNCTION commerce.reject_append_only_change();

CREATE TRIGGER payee_status_items_no_truncate
  BEFORE TRUNCATE ON commerce.payee_status_items
  FOR EACH STATEMENT EXECUTE FUNCTION commerce.reject_append_only_change();

COMMENT ON TABLE commerce.payee_status_readings IS 'CONFIDENTIAL: what the payment provider answered about the account of a payee contractor company, and when it was asked; the latest recent answer decides whether the company may be charged for and paid out (no bank, identity or tax data and no provider reason; append only).';
COMMENT ON TABLE commerce.payee_status_items IS 'CONFIDENTIAL: which payee contractor company a reconciliation item about its account status concerns (append only).';
