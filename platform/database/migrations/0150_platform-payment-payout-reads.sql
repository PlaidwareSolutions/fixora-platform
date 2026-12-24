-- 0150_platform-payment-payout-reads.sql (G-COM-002-10)
-- owner: platform
--
-- What the provider's own record showed when a staff member asked about a payout it accepted
-- and never reported paid or failed (ADR-0019 PC-5, amendment of 2026-12-24; plan
-- docs/implementation/FIX-COM-002-plan.md, Part 13). Expand only: one new table; no row is changed.
-- Only SQL valid on PostgreSQL 16 and 18.
--
-- Kept apart from platform.payment_provider_calls on purpose: a read never changes the call's
-- row, which is PENDING or, once its answer or the created report settled it, SUCCEEDED. So a later
-- webhook about the payout is handled as it would have been without this read. One row per completed read; the row whose read STARTED last is the
-- latest answer, so a slow older read never replaces a newer one. PAID and FAILED are written only
-- when the provider showed exactly the recorded reference and the asked amount; every other answer,
-- a failed read included, is NOTHING. The reference and the amount are therefore the call row's and
-- are not copied. Who asked and why is Commerce's audit row. Written only by
-- @fixora/platform-payments; append only. Retention is deferred to OD-W6-14 with the call record.

CREATE TABLE platform.payment_payout_reads (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  -- what a person who confirms names, so a newer read is never confirmed unseen
  read_id uuid NOT NULL DEFAULT gen_random_uuid()
    CONSTRAINT payment_payout_reads_read_id_key UNIQUE,
  operation_id uuid NOT NULL REFERENCES platform.payment_provider_calls (operation_id),
  finding text NOT NULL CONSTRAINT payment_payout_reads_finding_check
    CHECK (finding IN ('PAID', 'FAILED', 'NOTHING')),
  -- the provider's own time of what it showed; none when the read found nothing
  provider_occurred_at timestamptz CONSTRAINT payment_payout_reads_provider_occurred_at_check
    CHECK (isfinite(provider_occurred_at)),
  -- Fixora's time (database clock) just before the provider was asked
  started_at timestamptz NOT NULL CONSTRAINT payment_payout_reads_started_at_check
    CHECK (isfinite(started_at)),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT payment_payout_reads_found_shape_check
    CHECK ((finding = 'NOTHING') = (provider_occurred_at IS NULL))
);

CREATE INDEX payment_payout_reads_latest_idx
  ON platform.payment_payout_reads (operation_id, started_at DESC, id DESC);

CREATE FUNCTION platform.payment_payout_reads_append_only() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'platform.payment_payout_reads is append only'
    USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_payout_reads_append_only';
END;
$$;

CREATE TRIGGER payment_payout_reads_append_only
  BEFORE UPDATE OR DELETE ON platform.payment_payout_reads
  FOR EACH ROW EXECUTE FUNCTION platform.payment_payout_reads_append_only();

CREATE TRIGGER payment_payout_reads_no_truncate
  BEFORE TRUNCATE ON platform.payment_payout_reads
  FOR EACH STATEMENT EXECUTE FUNCTION platform.payment_payout_reads_append_only();

COMMENT ON TABLE platform.payment_payout_reads IS 'CONFIDENTIAL: what the payment provider showed when a staff member asked about a payout it never reported on (ADR-0019 PC-5, amendment 2026-12-24): the call, the finding and its times. No reference, amount or person. Written only by @fixora/platform-payments; append only.';
