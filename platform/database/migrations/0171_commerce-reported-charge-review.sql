-- 0171_commerce-reported-charge-review.sql (FIX-COM-005 box 4; G-COM-004-1)
-- owner: commerce
--
-- The check of a reported charge now also covers the kept hold of an ended job, and has two results. FALSE:
-- the provider shows no charge, so reports from before the read no longer count. CHARGED: the provider shows
-- the charge, and it is taken into the record. The table already holds that the person who confirms is not the
-- one who asked, and that a result is confirmed once: both now hold for a true charge as well. Expand only: the
-- rows of before are all FALSE. Only SQL valid on PostgreSQL 16 and 18.

ALTER TABLE commerce.false_charge_reviews
  ADD COLUMN result text NOT NULL DEFAULT 'FALSE' CONSTRAINT false_charge_reviews_result_check
    CHECK (result IN ('FALSE', 'CHARGED'));

-- one confirmed charge for each payment: a hold is charged at most once
CREATE UNIQUE INDEX false_charge_reviews_charged_key ON commerce.false_charge_reviews (payment_id)
  WHERE result = 'CHARGED' AND confirmed_at IS NOT NULL;

COMMENT ON TABLE commerce.false_charge_reviews IS 'CONFIDENTIAL: who read at the provider what became of a hold that was reported as charged, whether it was, and who confirmed it.';
