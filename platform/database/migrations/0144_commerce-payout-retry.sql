-- 0144_commerce-payout-retry.sql (FIX-COM-002 Part 10)
-- owner: commerce
--
-- A staff member retries a failed payout (owner decision 2026-12-02, OD-COM-003-03, the failed
-- payout; plan docs/implementation/FIX-COM-002-plan.md P10-D1 to P10-D7). The payout machine gains
-- FAILED -> RELEASE_PENDING, so a payout may now carry more than one release request over time,
-- and each attempt is another payout object at the provider. Only SQL valid on PostgreSQL 16
-- and 18.
--
-- 1. commerce.payout_release_intents: "one release per payout" (0117) becomes "one OPEN release
--    request per payout". A resolved request stays as the record of its attempt; a second open
--    one is still a defect the database refuses.
-- 2. commerce.payouts_guard(): the provider reference stays written once, with one exception:
--    the move FAILED -> RELEASE_PENDING clears it, so the new attempt's answer records its own.
--    The failed attempt keeps its reference on its provider call record. No other update may
--    change or clear a recorded reference.
ALTER TABLE commerce.payout_release_intents
  DROP CONSTRAINT payout_release_intents_payout_key;

CREATE UNIQUE INDEX payout_release_intents_open_payout_key
  ON commerce.payout_release_intents (payout_id)
  WHERE resolution IS NULL;

CREATE INDEX payout_release_intents_payout_idx
  ON commerce.payout_release_intents (payout_id, asked_at, created_at, operation_id);

CREATE OR REPLACE FUNCTION commerce.payouts_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.payee_amount_id IS DISTINCT FROM OLD.payee_amount_id
    OR NEW.processing_fee_id IS DISTINCT FROM OLD.processing_fee_id
    OR NEW.payment_id IS DISTINCT FROM OLD.payment_id
    OR NEW.payment_capture_id IS DISTINCT FROM OLD.payment_capture_id
    OR NEW.payee_share_minor IS DISTINCT FROM OLD.payee_share_minor
    OR NEW.processing_fee_minor IS DISTINCT FROM OLD.processing_fee_minor
    OR NEW.currency IS DISTINCT FROM OLD.currency
    OR NEW.payee_organization_id IS DISTINCT FROM OLD.payee_organization_id
    OR NEW.amount_minor IS DISTINCT FROM OLD.amount_minor
    OR NEW.provider IS DISTINCT FROM OLD.provider
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'commerce.payouts identity columns are fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payouts_identity_fixed';
  END IF;
  IF OLD.provider_payout_reference IS NOT NULL
    AND NEW.provider_payout_reference IS DISTINCT FROM OLD.provider_payout_reference
    AND NOT (
      OLD.state = 'FAILED'
      AND NEW.state = 'RELEASE_PENDING'
      AND NEW.provider_payout_reference IS NULL
    ) THEN
    RAISE EXCEPTION 'commerce.payouts the provider reference is written once'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payouts_provider_reference_fixed';
  END IF;
  RETURN NEW;
END;
$$;
