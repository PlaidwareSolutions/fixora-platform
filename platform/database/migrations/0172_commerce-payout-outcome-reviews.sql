-- commerce-payout-outcome-reviews (FIX-COM-005 box 4; G-COM-005-19, G-COM-005-26)
-- owner: commerce
--
-- A payout whose reports contradict each other is read at the provider by one staff member, and what the
-- provider showed is confirmed by another one. One row for each such read, written with the read itself;
-- confirmed once. Expand only: one new table and one key, no row is changed. Only SQL valid on PostgreSQL 16
-- and 18.
--
-- 1. commerce.payout_release_intents: a key over the request and its payout, so that a kept check can name
--    only a request of its own payout.
-- 2. commerce.payout_outcome_reviews: the checks, with the provider payout that a check found paid.
-- 3. commerce.payouts_guard() of 0144: a payout keeps only the reference of its LAST request. When two
--    people found that an earlier one was the one that paid, FAILED -> PAID would have recorded the failed
--    request's reference as the paid one. So a second exception: the payout takes another reference on that
--    move only, and that move needs its newest confirmed check to have found this very reference paid. The amount, the currency, the
--    company and the payment stay fixed, and every other change of a recorded reference stays refused. The
--    replaced reference stays on its own request's provider call record.
--    Not held here: that this payout used the reference in an earlier request. The code holds that (a read
--    asks only about the payouts named for its request, and keeps only one of those as paid); this guard
--    relies on the confirmed check. The provider call records are platform tables and are not read here.

ALTER TABLE commerce.payout_release_intents
  ADD CONSTRAINT payout_release_intents_request_payout_key UNIQUE (operation_id, payout_id);

CREATE TABLE commerce.payout_outcome_reviews (
  -- the kept read at the provider, by reference (platform.payment_payout_reads)
  provider_read_id uuid PRIMARY KEY,
  payout_id uuid NOT NULL REFERENCES commerce.payouts (id),
  operation_id uuid NOT NULL,
  finding text NOT NULL CONSTRAINT payout_outcome_reviews_finding_check
    CHECK (finding IN ('PAID', 'FAILED', 'NOTHING')),
  -- the one provider payout found paid
  paid_reference text CONSTRAINT payout_outcome_reviews_paid_reference_check
    CHECK (paid_reference ~ '^[\x21-\x3f\x41-\x7e]{1,255}$'),
  -- when the read began, on the database's clock
  read_at timestamptz NOT NULL CONSTRAINT payout_outcome_reviews_read_at_check
    CHECK (isfinite(read_at)),
  read_by_user_id uuid NOT NULL,
  confirmed_by_user_id uuid,
  confirmed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT payout_outcome_reviews_confirmed_check CHECK (
    (confirmed_by_user_id IS NULL) = (confirmed_at IS NULL)
    AND (confirmed_at IS NULL OR (isfinite(confirmed_at) AND finding <> 'NOTHING'))
  ),
  CONSTRAINT payout_outcome_reviews_paid_shape_check
    CHECK ((finding = 'PAID') = (paid_reference IS NOT NULL)),
  CONSTRAINT payout_outcome_reviews_second_person_check
    CHECK (confirmed_by_user_id <> read_by_user_id),
  CONSTRAINT payout_outcome_reviews_request_fkey FOREIGN KEY (operation_id, payout_id)
    REFERENCES commerce.payout_release_intents (operation_id, payout_id)
);

CREATE INDEX payout_outcome_reviews_operation_idx
  ON commerce.payout_outcome_reviews (operation_id, read_at);
CREATE INDEX payout_outcome_reviews_payout_idx
  ON commerce.payout_outcome_reviews (payout_id);

CREATE FUNCTION commerce.payout_outcome_reviews_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.confirmed_at IS NOT NULL
    OR (to_jsonb(NEW) - ARRAY['confirmed_by_user_id', 'confirmed_at'])
      IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['confirmed_by_user_id', 'confirmed_at']) THEN
    RAISE EXCEPTION 'commerce.payout_outcome_reviews is confirmed once'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payout_outcome_reviews_fixed';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER payout_outcome_reviews_guard_update
  BEFORE UPDATE ON commerce.payout_outcome_reviews
  FOR EACH ROW EXECUTE FUNCTION commerce.payout_outcome_reviews_guard();
CREATE TRIGGER payout_outcome_reviews_no_delete
  BEFORE DELETE ON commerce.payout_outcome_reviews
  FOR EACH ROW EXECUTE FUNCTION commerce.reject_delete();
CREATE TRIGGER payout_outcome_reviews_no_truncate
  BEFORE TRUNCATE ON commerce.payout_outcome_reviews
  FOR EACH STATEMENT EXECUTE FUNCTION commerce.reject_delete();

COMMENT ON TABLE commerce.payout_outcome_reviews IS 'CONFIDENTIAL: who read at the provider what became of a payout whose reports contradict each other, and who confirmed it.';
COMMENT ON COLUMN commerce.payout_outcome_reviews.paid_reference IS 'CONFIDENTIAL: the provider''s opaque payout identifier that the check found paid; never logged.';
COMMENT ON COLUMN commerce.payout_outcome_reviews.read_by_user_id IS 'CONFIDENTIAL: the staff member who asked for the read; never logged.';
COMMENT ON COLUMN commerce.payout_outcome_reviews.confirmed_by_user_id IS 'CONFIDENTIAL: the second staff member; never logged.';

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
  IF OLD.state = 'FAILED' AND NEW.state = 'PAID' AND NOT EXISTS (
    SELECT 1 FROM commerce.payout_outcome_reviews review
     WHERE review.payout_id = NEW.id
       AND review.confirmed_at IS NOT NULL
       AND review.paid_reference = NEW.provider_payout_reference
       AND NOT EXISTS (
         SELECT 1 FROM commerce.payout_outcome_reviews newer
          WHERE newer.payout_id = NEW.id
            AND newer.confirmed_at IS NOT NULL
            -- also one of the same moment that found something else
            AND newer.read_at >= review.read_at
            AND newer.paid_reference IS DISTINCT FROM review.paid_reference
       )
  ) THEN
    RAISE EXCEPTION 'commerce.payouts a failed payout is paid only as two people found it'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payouts_paid_after_failed_fixed';
  END IF;
  IF OLD.provider_payout_reference IS NOT NULL
    AND NEW.provider_payout_reference IS DISTINCT FROM OLD.provider_payout_reference
    AND NOT (
      OLD.state = 'FAILED'
      AND NEW.state = 'RELEASE_PENDING'
      AND NEW.provider_payout_reference IS NULL
    )
    -- checked above
    AND NOT (OLD.state = 'FAILED' AND NEW.state = 'PAID') THEN
    RAISE EXCEPTION 'commerce.payouts the provider reference is written once'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payouts_provider_reference_fixed';
  END IF;
  RETURN NEW;
END;
$$;
