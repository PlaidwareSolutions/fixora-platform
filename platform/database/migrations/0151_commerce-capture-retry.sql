-- 0151_commerce-capture-retry.sql (FIX-COM-005)
-- owner: commerce
--
-- A staff member may try a declined charge again (owner's answer of 2026-12-24, OD-COM-003-03; plan
-- docs/implementation/FIX-COM-005-plan.md, "A declined charge may be tried again", R-13). A payment
-- may now carry more than one request to charge it over time, but never two open ones: a second open
-- request is a defect the database refuses, whatever the code decided. This adds a rule. No existing row
-- can break it: a payment could be asked to be charged only once until now (nothing leads back to
-- AUTHORIZED), and no deployable composes a payment provider. Only SQL valid on PostgreSQL
-- 16 and 18.
CREATE UNIQUE INDEX provider_call_intents_open_capture_key
  ON commerce.provider_call_intents (payment_id)
  WHERE command = 'CapturePayment' AND resolution IS NULL;
