-- 0127_commerce-payment-entry.sql (G-COM-002-1)
-- owner: commerce
--
-- The payer's card entry (docs/implementation/G-COM-002-1-plan.md, D-3, D-4; ADR-0019 PC-1, PC-3,
-- PC-4, PC-8; ADR-0021 SC-2 option A and SC-3 item 1, accepted 2026-12-01). Only SQL valid on
-- PostgreSQL 16 and 18.
--
-- 1. commerce.customer_payment_profile_references: under direct charges the provider's customer is
--    created on the payee's connected account, so a payer has one customer reference per provider
--    AND payee (contractor company, FD-11). The column is NOT NULL with no default: no command has
--    ever written this table (G-COM-002-1; only test suites on fresh databases did), so it holds no
--    row in any environment, and a row that somehow existed would stop the migration rather than be
--    given an invented payee. The unique key moves from (payer, provider) to (payer, provider, payee).
-- 2. commerce.customer_reference_intents: what a payer's PreparePaymentEntry asked the provider for
--    when it created the payer's customer reference, recorded and committed BEFORE the call (ADR-0019
--    PC-4, the business area's part) under the operation id the provider receives (PC-1): the payer,
--    the provider, the payee and the payee reference row the call sends. At most one open ask per
--    payer, provider and payee. The resolution is written once: RECORDED (the customer reference was
--    recorded from the provider's answer) or NOT_APPLIED (the provider refused the call and did not
--    act, so a later request asks anew). An ask whose call was unavailable stays open (the same id is
--    claimed again as the next attempt, PC-3); an ask whose outcome is unclear stays open for a person
--    (PC-5). A table of its own: provider_call_intents is payment- and money-shaped and both money
--    sweeps read it.
--
-- Retention: one deferred class (commerce-customer-reference-intent), blocked by OD-W6-14 like every
-- commerce record; the schema refuses DELETE and TRUNCATE.

ALTER TABLE commerce.customer_payment_profile_references
  ADD COLUMN payee_organization_id uuid NOT NULL;

ALTER TABLE commerce.customer_payment_profile_references
  DROP CONSTRAINT customer_payment_profile_references_payer_key;

ALTER TABLE commerce.customer_payment_profile_references
  ADD CONSTRAINT customer_payment_profile_references_payer_payee_key
    UNIQUE (payer_user_id, provider, payee_organization_id);

COMMENT ON COLUMN commerce.customer_payment_profile_references.payee_organization_id IS 'CONFIDENTIAL: the payee contractor company on whose provider account the customer was created (ADR-0021 SC-2 option A), by reference; never logged.';

CREATE TABLE commerce.customer_reference_intents (
  -- the Fixora operation id the provider receives (ADR-0019 PC-1)
  operation_id uuid PRIMARY KEY,
  -- the payer (the request's creator, OD-W6-18 option A), who also asked: Customer & Identity, by reference
  payer_user_id uuid NOT NULL,
  provider text NOT NULL CONSTRAINT customer_reference_intents_provider_check
    CHECK (provider ~ '^[a-z][a-z0-9-]{0,31}$'),
  -- the payee contractor company (FD-11), a Customer & Identity organization: by reference
  payee_organization_id uuid NOT NULL,
  -- the payee reference row the call sends (ADR-0021 SC-3 item 1)
  payee_provider_reference_id uuid NOT NULL,
  -- the payment whose card entry asked (context for a person; by reference within commerce)
  payment_id uuid NOT NULL REFERENCES commerce.payments (id),
  asked_at timestamptz NOT NULL CONSTRAINT customer_reference_intents_asked_at_check
    CHECK (isfinite(asked_at)),
  resolution text CONSTRAINT customer_reference_intents_resolution_check
    CHECK (resolution IN ('RECORDED', 'NOT_APPLIED')),
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT customer_reference_intents_payee_reference_fkey
    FOREIGN KEY (payee_provider_reference_id, payee_organization_id, provider)
    REFERENCES commerce.payee_provider_references (id, payee_organization_id, provider),
  CONSTRAINT customer_reference_intents_resolution_shape_check CHECK (
    (resolution IS NULL) = (resolved_at IS NULL)
    AND (resolved_at IS NULL OR (isfinite(resolved_at) AND resolved_at >= asked_at))
  )
);

-- at most one open ask per payer, provider and payee (D-3)
CREATE UNIQUE INDEX customer_reference_intents_open_key
  ON commerce.customer_reference_intents (payer_user_id, provider, payee_organization_id)
  WHERE resolution IS NULL;

-- What was asked is fixed once recorded; the resolution is written once.
CREATE FUNCTION commerce.customer_reference_intents_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.operation_id IS DISTINCT FROM OLD.operation_id
    OR NEW.payer_user_id IS DISTINCT FROM OLD.payer_user_id
    OR NEW.provider IS DISTINCT FROM OLD.provider
    OR NEW.payee_organization_id IS DISTINCT FROM OLD.payee_organization_id
    OR NEW.payee_provider_reference_id IS DISTINCT FROM OLD.payee_provider_reference_id
    OR NEW.payment_id IS DISTINCT FROM OLD.payment_id
    OR NEW.asked_at IS DISTINCT FROM OLD.asked_at
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'commerce.customer_reference_intents what was asked is fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'customer_reference_intents_ask_fixed';
  END IF;
  IF OLD.resolution IS NOT NULL THEN
    RAISE EXCEPTION 'commerce.customer_reference_intents a resolution is written once'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'customer_reference_intents_resolved_fixed';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER customer_reference_intents_guard_update
  BEFORE UPDATE ON commerce.customer_reference_intents
  FOR EACH ROW EXECUTE FUNCTION commerce.customer_reference_intents_guard();

CREATE TRIGGER customer_reference_intents_no_delete
  BEFORE DELETE ON commerce.customer_reference_intents
  FOR EACH ROW EXECUTE FUNCTION commerce.reject_delete();

CREATE TRIGGER customer_reference_intents_no_truncate
  BEFORE TRUNCATE ON commerce.customer_reference_intents
  FOR EACH STATEMENT EXECUTE FUNCTION commerce.reject_delete();

COMMENT ON TABLE commerce.customer_reference_intents IS 'CONFIDENTIAL: what a payer''s PreparePaymentEntry asked the payment provider for when it created the payer''s customer reference on the payee''s account, recorded before the call under the operation id the provider receives; the ask is fixed, the resolution written once (no reference, card or bank data).';
COMMENT ON COLUMN commerce.customer_reference_intents.payer_user_id IS 'CONFIDENTIAL: the payer who asked; never logged.';
COMMENT ON COLUMN commerce.customer_reference_intents.payee_organization_id IS 'CONFIDENTIAL: the payee contractor company on whose provider account the customer is asked for (ADR-0021 SC-2 option A), by reference; never logged.';
COMMENT ON COLUMN commerce.customer_reference_intents.payee_provider_reference_id IS 'CONFIDENTIAL: the payee provider reference row whose account the call names (the reference itself stays in that row); never logged.';
