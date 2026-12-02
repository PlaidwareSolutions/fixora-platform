-- 0145_commerce-payee-onboarding.sql (FIX-COM-002 Part 11; G-COM-002-7)
-- owner: commerce
--
-- A staff member starts the provider's hosted onboarding for a contractor company (owner decision
-- 2026-12-02, G-COM-002-7 and OD-W6-21 option A; plan docs/implementation/FIX-COM-002-plan.md
-- P11-D1 to P11-D8; ADR-0019 PC-1, PC-3, PC-4, PC-8; ADR-0021 SC-7). Only SQL valid on
-- PostgreSQL 16 and 18.
--
-- commerce.payee_onboarding_intents: what StartPayeeOnboarding asked the provider for when it
-- created the payee's provider account, recorded and committed BEFORE the call (PC-4) under the
-- operation id the provider receives (PC-1): the payee company, the provider and the staff member
-- who asked. At most one open ask per payee and provider. The resolution is written once: RECORDED
-- (the payee's provider reference was recorded from the provider's answer) or NOT_APPLIED (the
-- provider refused the call and did not act, so a later request asks anew). An ask whose call was
-- unavailable stays open (the same id is claimed again as the next attempt, PC-3); an ask whose
-- outcome is unclear stays open for a person (PC-5). No provider reference and no onboarding
-- address is kept here: the reference is the commerce.payee_provider_references row, written with
-- the resolution, and the address is never stored (PC-8).
--
-- Retention: one deferred class (commerce-payee-onboarding-intent), blocked by OD-W6-14 like every
-- commerce record; the schema refuses DELETE and TRUNCATE.

CREATE TABLE commerce.payee_onboarding_intents (
  -- the Fixora operation id the provider receives (ADR-0019 PC-1)
  operation_id uuid PRIMARY KEY,
  -- the payee contractor company (FD-11): Marketplace Supply's contractor, by reference
  payee_organization_id uuid NOT NULL,
  provider text NOT NULL CONSTRAINT payee_onboarding_intents_provider_check
    CHECK (provider ~ '^[a-z][a-z0-9-]{0,31}$'),
  -- the staff member who asked: Customer & Identity, by reference
  asked_by_user_id uuid NOT NULL,
  asked_at timestamptz NOT NULL CONSTRAINT payee_onboarding_intents_asked_at_check
    CHECK (isfinite(asked_at)),
  resolution text CONSTRAINT payee_onboarding_intents_resolution_check
    CHECK (resolution IN ('RECORDED', 'NOT_APPLIED')),
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT payee_onboarding_intents_resolution_shape_check CHECK (
    (resolution IS NULL) = (resolved_at IS NULL)
    AND (resolved_at IS NULL OR (isfinite(resolved_at) AND resolved_at >= asked_at))
  )
);

-- at most one open ask per payee and provider (P11-D3)
CREATE UNIQUE INDEX payee_onboarding_intents_open_key
  ON commerce.payee_onboarding_intents (payee_organization_id, provider)
  WHERE resolution IS NULL;

CREATE INDEX payee_onboarding_intents_payee_idx
  ON commerce.payee_onboarding_intents (payee_organization_id, provider, asked_at);

-- What was asked is fixed once recorded; the resolution is written once.
CREATE FUNCTION commerce.payee_onboarding_intents_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.operation_id IS DISTINCT FROM OLD.operation_id
    OR NEW.payee_organization_id IS DISTINCT FROM OLD.payee_organization_id
    OR NEW.provider IS DISTINCT FROM OLD.provider
    OR NEW.asked_by_user_id IS DISTINCT FROM OLD.asked_by_user_id
    OR NEW.asked_at IS DISTINCT FROM OLD.asked_at
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'commerce.payee_onboarding_intents what was asked is fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payee_onboarding_intents_ask_fixed';
  END IF;
  IF OLD.resolution IS NOT NULL THEN
    RAISE EXCEPTION 'commerce.payee_onboarding_intents a resolution is written once'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payee_onboarding_intents_resolved_fixed';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER payee_onboarding_intents_guard_update
  BEFORE UPDATE ON commerce.payee_onboarding_intents
  FOR EACH ROW EXECUTE FUNCTION commerce.payee_onboarding_intents_guard();

CREATE TRIGGER payee_onboarding_intents_no_delete
  BEFORE DELETE ON commerce.payee_onboarding_intents
  FOR EACH ROW EXECUTE FUNCTION commerce.reject_delete();

CREATE TRIGGER payee_onboarding_intents_no_truncate
  BEFORE TRUNCATE ON commerce.payee_onboarding_intents
  FOR EACH STATEMENT EXECUTE FUNCTION commerce.reject_delete();

COMMENT ON TABLE commerce.payee_onboarding_intents IS 'CONFIDENTIAL: what a staff member''s StartPayeeOnboarding asked the payment provider for when it created a payee company''s provider account, recorded before the call under its operation id, with its resolution. No provider reference, onboarding address, bank or identity field.';
COMMENT ON COLUMN commerce.payee_onboarding_intents.payee_organization_id IS 'CONFIDENTIAL: the payee contractor company the provider account is asked for, by reference; never logged.';
COMMENT ON COLUMN commerce.payee_onboarding_intents.asked_by_user_id IS 'CONFIDENTIAL: the staff member who asked; never logged.';
