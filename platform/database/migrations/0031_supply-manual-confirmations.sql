-- 0031_supply-manual-confirmations.sql (FIX-SUP-002)
-- owner: marketplace-supply
--
-- The recorded manual confirmation that satisfies PAYMENT_PENDING until Commerce exists (founder
-- round 8, 2026-11-08, W3-C5; FIX-SUP-002 decision D6): who confirmed (a Fixora person holding the
-- staff permission), a closed reason code and when. One row per technician and step, never updated
-- and never deleted by this domain. Expand only: one table, one trigger on the existing guard
-- function, comments. No amount, no threshold and no free text: the reason is a code. user ids are
-- bare identifiers of Customer & Identity with no foreign key (Data Architecture section 10). Only
-- SQL valid on PostgreSQL 16 and 18.

CREATE TABLE supply.manual_confirmations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  technician_id uuid NOT NULL REFERENCES supply.technicians (id),
  step text NOT NULL CONSTRAINT manual_confirmations_step_check
    CHECK (step IN ('PAYMENT_READINESS')),
  confirmed_by_user_id uuid NOT NULL,
  reason_code text NOT NULL CONSTRAINT manual_confirmations_reason_code_check
    CHECK (reason_code ~ '^[A-Z][A-Z0-9_]{0,63}$'),
  confirmed_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT manual_confirmations_technician_step_key UNIQUE (technician_id, step)
);

CREATE TRIGGER manual_confirmations_no_update
  BEFORE UPDATE ON supply.manual_confirmations
  FOR EACH ROW EXECUTE FUNCTION supply.reject_update();

COMMENT ON TABLE supply.manual_confirmations IS 'CONFIDENTIAL: a recorded manual confirmation of an onboarding step by a Fixora person (actor, reason code, time); satisfies PAYMENT_PENDING until Commerce (W3-C5). Append only.';
COMMENT ON COLUMN supply.manual_confirmations.confirmed_by_user_id IS 'CONFIDENTIAL: Customer & Identity user id, by reference.';
