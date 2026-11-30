-- 0099_risk-claim-withdrawal.sql (FIX-RISK-009 withdrawal, Part B)
-- owner: trust-risk
--
-- The "opened in error" withdrawal of a claim (founder round 25, OD-RISK-009-04 option A; founder
-- round 31, OD-RISK-009-05 option A; docs/implementation/FIX-RISK-009-withdrawal-plan.md, W-6 and
-- W-7). Two new arrows of the claim machine, OPEN -> CLOSED and EVIDENCE_GATHERING -> CLOSED, taken
-- only by WithdrawClaim, which writes no outcome. A CLOSED claim without an outcome is therefore a
-- withdrawn claim: a REMEDIATION claim carries its outcome (claims_outcome_check) and the guard
-- forbids changing it, so the step from REMEDIATION to CLOSED keeps it.
--
-- 1. claims_outcome_check: the outcome and its list version exist together; required in DECISION and
--    REMEDIATION; absent in OPEN, EVIDENCE_GATHERING and REVIEW; either in CLOSED.
-- 2. claim_transitions_step_check: the five steps of the chain plus the two withdrawal steps.
-- 3. risk.guard_claim_update(): the same seven status pairs; the rest of the function is unchanged
--    (identity fixed, version plus one, the outcome set exactly at the decision and never changed).
--
-- No new column, table, function or trigger: two CHECKs are replaced and the body of the existing
-- risk.guard_claim_update() is replaced (CREATE OR REPLACE, same name and trigger); no data change;
-- no outcome code is written here. Safe on
-- existing rows: before this migration a row is OPEN, EVIDENCE_GATHERING or REVIEW without an outcome,
-- or DECISION, REMEDIATION or CLOSED with one, and its step rows are chain steps; both new CHECKs admit
-- every such row (they only add combinations), so re-adding them validates. If a row failed, ADD
-- CONSTRAINT would fail and the runner would roll the migration back with nothing altered. The Trust &
-- Risk claim repository integration test applies this file over rows of every state written under the
-- 0078 rules. Only SQL valid on PostgreSQL 16 and 18.

ALTER TABLE risk.claims DROP CONSTRAINT claims_outcome_check;
ALTER TABLE risk.claims ADD CONSTRAINT claims_outcome_check CHECK (
  (outcome_code IS NULL) = (outcome_policy_version_id IS NULL)
  AND (status NOT IN ('DECISION', 'REMEDIATION') OR outcome_code IS NOT NULL)
  AND (status NOT IN ('OPEN', 'EVIDENCE_GATHERING', 'REVIEW') OR outcome_code IS NULL)
);

ALTER TABLE risk.claim_transitions DROP CONSTRAINT claim_transitions_step_check;
ALTER TABLE risk.claim_transitions ADD CONSTRAINT claim_transitions_step_check CHECK (
  (from_status, to_status) IN (
    ('OPEN', 'EVIDENCE_GATHERING'),
    ('EVIDENCE_GATHERING', 'REVIEW'),
    ('REVIEW', 'DECISION'),
    ('DECISION', 'REMEDIATION'),
    ('REMEDIATION', 'CLOSED'),
    ('OPEN', 'CLOSED'),
    ('EVIDENCE_GATHERING', 'CLOSED')
  )
);

-- An update advances the status one step along section 5 or withdraws a claim opened in error, with
-- the version plus one, and changes nothing else but the outcome (set exactly when the status becomes
-- DECISION) and updated_at.
CREATE OR REPLACE FUNCTION risk.guard_claim_update() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF (NEW.id, NEW.work_order_id, NEW.service_request_id, NEW.incident_id, NEW.opened_by_actor_type,
      NEW.opened_by_actor_id, NEW.operation_id, NEW.created_at)
     IS DISTINCT FROM
     (OLD.id, OLD.work_order_id, OLD.service_request_id, OLD.incident_id, OLD.opened_by_actor_type,
      OLD.opened_by_actor_id, OLD.operation_id, OLD.created_at) THEN
    RAISE EXCEPTION 'risk.claims: the identity of a claim is fixed once recorded'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'claims_immutable';
  END IF;
  IF (OLD.status, NEW.status) NOT IN (
      ('OPEN', 'EVIDENCE_GATHERING'),
      ('EVIDENCE_GATHERING', 'REVIEW'),
      ('REVIEW', 'DECISION'),
      ('DECISION', 'REMEDIATION'),
      ('REMEDIATION', 'CLOSED'),
      ('OPEN', 'CLOSED'),
      ('EVIDENCE_GATHERING', 'CLOSED')
    ) OR NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'risk.claims: a claim moves one step along its state machine at a time'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'claims_transition';
  END IF;
  IF NEW.status = 'DECISION' THEN
    IF NEW.outcome_code IS NULL OR NEW.outcome_policy_version_id IS NULL THEN
      RAISE EXCEPTION 'risk.claims: a decision records its outcome'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'claims_outcome_fixed';
    END IF;
  ELSIF (NEW.outcome_code, NEW.outcome_policy_version_id)
        IS DISTINCT FROM (OLD.outcome_code, OLD.outcome_policy_version_id) THEN
    RAISE EXCEPTION 'risk.claims: the outcome is recorded by the decision only and never changes'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'claims_outcome_fixed';
  END IF;
  RETURN NEW;
END;
$$;
