-- 0157_platform-payment-closed-call-reads.sql (G-COM-005-13)
-- owner: platform
--
-- What the provider's own record showed when a staff member asked about a refund whose request
-- Fixora had already closed without a result (ADR-0019 PC-5, second amendment of 2026-12-24; plan
-- docs/implementation/FIX-COM-005-plan.md). Expand only: two new
-- tables; no row is changed. Only SQL valid on PostgreSQL 16 and 18.
--
-- Kept apart from platform.payment_provider_calls on purpose: the call's row keeps the provider's
-- first answer. One row per completed read; the row whose read STARTED last is the latest answer.
-- SUCCEEDED and DECLINED are written only when the provider showed that refund, a success only with
-- exactly the asked amount; every other answer, a failed read included, is NOTHING. The reference is
-- kept because a declined call may hold none. Who asked and why is Commerce's audit row. Written only
-- by @fixora/platform-payments; append only. Retention is deferred to OD-W6-14 with the call record.

CREATE TABLE platform.payment_closed_call_reads (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  -- what a person who confirms names, so a newer read is never confirmed unseen
  read_id uuid NOT NULL DEFAULT gen_random_uuid()
    CONSTRAINT payment_closed_call_reads_read_id_key UNIQUE,
  operation_id uuid NOT NULL REFERENCES platform.payment_provider_calls (operation_id),
  finding text NOT NULL CONSTRAINT payment_closed_call_reads_finding_check
    CHECK (finding IN ('SUCCEEDED', 'DECLINED', 'NOTHING')),
  -- the format of 0155, without "@": it can hold neither a sentence nor an e-mail address
  provider_reference text CONSTRAINT payment_closed_call_reads_provider_reference_check
    CHECK (provider_reference ~ '^[\x21-\x3f\x41-\x7e]{1,255}$'),
  -- the provider's own time of what it showed; none when the read found nothing
  provider_occurred_at timestamptz CONSTRAINT payment_closed_call_reads_occurred_at_check
    CHECK (isfinite(provider_occurred_at)),
  -- Fixora's time (database clock) just before the provider was asked
  started_at timestamptz NOT NULL CONSTRAINT payment_closed_call_reads_started_at_check
    CHECK (isfinite(started_at)),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT payment_closed_call_reads_found_shape_check
    CHECK ((finding = 'NOTHING') = (provider_occurred_at IS NULL)
      AND (finding = 'NOTHING') = (provider_reference IS NULL))
);

CREATE INDEX payment_closed_call_reads_latest_idx
  ON platform.payment_closed_call_reads (operation_id, started_at DESC, id DESC);

CREATE FUNCTION platform.payment_closed_call_reads_append_only() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'platform.payment_closed_call_reads is append only'
    USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_closed_call_reads_append_only';
END;
$$;

CREATE TRIGGER payment_closed_call_reads_append_only
  BEFORE UPDATE OR DELETE ON platform.payment_closed_call_reads
  FOR EACH ROW EXECUTE FUNCTION platform.payment_closed_call_reads_append_only();

CREATE TRIGGER payment_closed_call_reads_no_truncate
  BEFORE TRUNCATE ON platform.payment_closed_call_reads
  FOR EACH STATEMENT EXECUTE FUNCTION platform.payment_closed_call_reads_append_only();

-- The amount the provider's own answer named (G-COM-005-13). When the call was settled before its answer
-- came, the call's record does not show it, so nobody could see that the answer said another amount than
-- a later read. No row for an answer that named none, or that was saved before this table. A table of
-- its own, as platform.payment_provider_call_amounts is: a money column is never empty (ADR-0018 M-15).
CREATE TABLE platform.payment_call_answer_amounts (
  operation_id uuid NOT NULL REFERENCES platform.payment_provider_calls (operation_id),
  attempt integer NOT NULL CONSTRAINT payment_call_answer_amounts_attempt_check CHECK (attempt >= 1),
  currency text NOT NULL CONSTRAINT payment_call_answer_amounts_currency_check
    CHECK (currency ~ '^[A-Z]{3}$'),
  -- a magnitude (ADR-0018 M-6): the provider's answer may report zero
  amount_minor bigint NOT NULL CONSTRAINT payment_call_answer_amounts_amount_minor_check
    CHECK (amount_minor BETWEEN 0 AND 9007199254740991),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT payment_call_answer_amounts_currency_supported CHECK (currency IN ('USD')),
  PRIMARY KEY (operation_id, attempt)
);

COMMENT ON TABLE platform.payment_call_answer_amounts IS 'CONFIDENTIAL: the amount the payment provider''s own answer to one attempt of a money call named (G-COM-005-13; ADR-0018 M-4). Written only by @fixora/platform-payments, with the answer.';
COMMENT ON TABLE platform.payment_closed_call_reads IS 'CONFIDENTIAL: what the payment provider showed when a staff member asked about a refund whose request was closed without a result (ADR-0019 PC-5, second amendment 2026-12-24): the call, the finding, the provider reference and its times. No amount or person. Written only by @fixora/platform-payments; append only.';
