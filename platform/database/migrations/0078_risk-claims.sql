-- 0078_risk-claims.sql (FIX-RISK-009)
-- owner: trust-risk
--
-- The Claim tables of the risk schema (Trust & Risk Domain Specification sections 3, 5, 6 and 12;
-- FIX-RISK-009 decisions D-1 to D-7; OD-W6-16 open, its placeholder: staff only, an open claim always
-- holds payout, ClaimSLAMonitor only reports). Three tables:
--
-- 1. risk.claims: one row per claim. The work order and its service request as plain references to
--    Service Execution records (no cross-schema foreign key), an optional incident of this schema
--    (a same-schema foreign key: a claim names an incident, nothing here changes one, OD-RISK-007-02),
--    the status of section 5, the decision's outcome code and the version of the policy
--    trust-risk.claim-outcomes that listed it (null until DECISION, then fixed), the opening person,
--    the open operation id, a version and the timestamps.
-- 2. risk.claim_evidence: one evidence reference per row (a work order or an incident by id, never a
--    copy), who recorded it and when, its operation id. Append only.
-- 3. risk.claim_transitions: one row per state a claim reached after OPEN (from, to, the person, the
--    instant, the operation id). Append only.
--
-- No column holds free text, a category, an amount or a party id (D-1, D-4). No outcome code is
-- written in this file: the CHECK only bounds the token grammar of the policy (an upper-case token).
-- A claim is born OPEN at version 1; an update may only advance one step along section 5 with the
-- version plus one and the identity columns unchanged; the outcome is set exactly when the status
-- becomes DECISION and never changes after. No row of the three tables is ever deleted (reject_delete,
-- as on the other risk tables). Only a person acts on a claim, so every actor column is a user. Every
-- CHECK and unique constraint is named. Trigger functions name their tables schema-qualified and set
-- no search_path (the runner's empty search_path). Only SQL valid on PostgreSQL 16 and 18.

CREATE TABLE risk.claims (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  work_order_id uuid NOT NULL,
  service_request_id uuid NOT NULL,
  incident_id uuid CONSTRAINT claims_incident_fkey REFERENCES risk.incidents (id),
  status text NOT NULL DEFAULT 'OPEN' CONSTRAINT claims_status_check
    CHECK (status IN ('OPEN', 'EVIDENCE_GATHERING', 'REVIEW', 'DECISION', 'REMEDIATION', 'CLOSED')),
  outcome_code text CONSTRAINT claims_outcome_code_check
    CHECK (outcome_code ~ '^[A-Z][A-Z0-9_]{0,63}$'),
  outcome_policy_version_id uuid
    CONSTRAINT claims_outcome_policy_version_fkey REFERENCES risk.policy_versions (id),
  opened_by_actor_type text NOT NULL CONSTRAINT claims_opened_by_actor_type_check
    CHECK (opened_by_actor_type IN ('user')),
  opened_by_actor_id uuid NOT NULL,
  operation_id uuid NOT NULL,
  version integer NOT NULL DEFAULT 1 CONSTRAINT claims_version_check CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT date_trunc('milliseconds', now()),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- the outcome and its list version exist together, and only from DECISION on
  CONSTRAINT claims_outcome_check CHECK (
    (outcome_code IS NULL) = (outcome_policy_version_id IS NULL)
    AND ((outcome_code IS NOT NULL) = (status IN ('DECISION', 'REMEDIATION', 'CLOSED')))
  ),
  CONSTRAINT claims_operation_id_key UNIQUE (operation_id)
);

-- The staff reads: the claims of one work order, and the queue of one state, oldest first.
CREATE INDEX claims_work_order_idx ON risk.claims (work_order_id, created_at, id);
CREATE INDEX claims_status_idx ON risk.claims (status, created_at, id);

-- The referencing sides of the two same-schema foreign keys.
CREATE INDEX claims_incident_idx ON risk.claims (incident_id) WHERE incident_id IS NOT NULL;
CREATE INDEX claims_outcome_policy_version_idx
  ON risk.claims (outcome_policy_version_id) WHERE outcome_policy_version_id IS NOT NULL;

CREATE TABLE risk.claim_evidence (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  claim_id uuid NOT NULL CONSTRAINT claim_evidence_claim_fkey REFERENCES risk.claims (id),
  kind text NOT NULL CONSTRAINT claim_evidence_kind_check CHECK (kind IN ('WORK_ORDER', 'INCIDENT')),
  reference_id uuid NOT NULL,
  recorded_by_actor_type text NOT NULL CONSTRAINT claim_evidence_recorded_by_actor_type_check
    CHECK (recorded_by_actor_type IN ('user')),
  recorded_by_actor_id uuid NOT NULL,
  operation_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT date_trunc('milliseconds', now()),
  CONSTRAINT claim_evidence_operation_id_key UNIQUE (operation_id),
  CONSTRAINT claim_evidence_reference_key UNIQUE (claim_id, kind, reference_id)
);

CREATE TABLE risk.claim_transitions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  claim_id uuid NOT NULL CONSTRAINT claim_transitions_claim_fkey REFERENCES risk.claims (id),
  from_status text NOT NULL CONSTRAINT claim_transitions_from_status_check
    CHECK (from_status IN ('OPEN', 'EVIDENCE_GATHERING', 'REVIEW', 'DECISION', 'REMEDIATION')),
  to_status text NOT NULL CONSTRAINT claim_transitions_to_status_check
    CHECK (to_status IN ('EVIDENCE_GATHERING', 'REVIEW', 'DECISION', 'REMEDIATION', 'CLOSED')),
  actor_type text NOT NULL CONSTRAINT claim_transitions_actor_type_check
    CHECK (actor_type IN ('user')),
  actor_id uuid NOT NULL,
  operation_id uuid NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT date_trunc('milliseconds', now()),
  -- one step along section 5 at a time
  CONSTRAINT claim_transitions_step_check CHECK (
    (from_status, to_status) IN (
      ('OPEN', 'EVIDENCE_GATHERING'),
      ('EVIDENCE_GATHERING', 'REVIEW'),
      ('REVIEW', 'DECISION'),
      ('DECISION', 'REMEDIATION'),
      ('REMEDIATION', 'CLOSED')
    )
  ),
  CONSTRAINT claim_transitions_operation_id_key UNIQUE (operation_id),
  CONSTRAINT claim_transitions_claim_step_key UNIQUE (claim_id, to_status)
);

-- Guards -------------------------------------------------------------------------------------------

-- A claim is born OPEN, at version 1, with no outcome.
CREATE FUNCTION risk.guard_claim_insert() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.status <> 'OPEN' OR NEW.version <> 1 OR NEW.outcome_code IS NOT NULL
     OR NEW.outcome_policy_version_id IS NOT NULL THEN
    RAISE EXCEPTION 'risk.claims: a claim is born OPEN at version 1 with no outcome'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'claims_born_open';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER claims_guard_insert
  BEFORE INSERT ON risk.claims
  FOR EACH ROW EXECUTE FUNCTION risk.guard_claim_insert();

-- An update advances the status one step along section 5, with the version plus one, and changes
-- nothing else but the outcome (set exactly when the status becomes DECISION) and updated_at.
CREATE FUNCTION risk.guard_claim_update() RETURNS trigger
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
      ('REMEDIATION', 'CLOSED')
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

CREATE TRIGGER claims_guard_update
  BEFORE UPDATE ON risk.claims
  FOR EACH ROW EXECUTE FUNCTION risk.guard_claim_update();

CREATE TRIGGER claims_reject_delete
  BEFORE DELETE ON risk.claims
  FOR EACH ROW EXECUTE FUNCTION risk.reject_delete();

CREATE TRIGGER claims_reject_truncate
  BEFORE TRUNCATE ON risk.claims
  FOR EACH STATEMENT EXECUTE FUNCTION risk.reject_delete();

-- A step row records the step its claim has just made: its target is the claim's current status
-- (the claim's UPDATE comes first in the same transaction). Review MINOR-1, as FIX-RISK-008.
CREATE FUNCTION risk.guard_claim_transition_insert() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  current_status text;
BEGIN
  SELECT c.status INTO current_status FROM risk.claims AS c WHERE c.id = NEW.claim_id;
  IF current_status IS DISTINCT FROM NEW.to_status THEN
    RAISE EXCEPTION 'risk.claim_transitions: a step row records the step its claim has just made'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'claim_transitions_matches_claim';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER claim_transitions_guard_insert
  BEFORE INSERT ON risk.claim_transitions
  FOR EACH ROW EXECUTE FUNCTION risk.guard_claim_transition_insert();

-- Evidence is recorded only while the claim is OPEN or EVIDENCE_GATHERING (no arrow back from
-- REVIEW). Review MINOR-1.
CREATE FUNCTION risk.guard_claim_evidence_insert() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  current_status text;
BEGIN
  SELECT c.status INTO current_status FROM risk.claims AS c WHERE c.id = NEW.claim_id;
  IF current_status IS NULL OR current_status NOT IN ('OPEN', 'EVIDENCE_GATHERING') THEN
    RAISE EXCEPTION 'risk.claim_evidence: evidence is recorded only before the review'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'claim_evidence_before_review';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER claim_evidence_guard_insert
  BEFORE INSERT ON risk.claim_evidence
  FOR EACH ROW EXECUTE FUNCTION risk.guard_claim_evidence_insert();

-- Evidence references and transitions are append only.
CREATE TRIGGER claim_evidence_reject_update
  BEFORE UPDATE ON risk.claim_evidence
  FOR EACH ROW EXECUTE FUNCTION risk.reject_append_only_change();

CREATE TRIGGER claim_evidence_reject_delete
  BEFORE DELETE ON risk.claim_evidence
  FOR EACH ROW EXECUTE FUNCTION risk.reject_delete();

CREATE TRIGGER claim_evidence_reject_truncate
  BEFORE TRUNCATE ON risk.claim_evidence
  FOR EACH STATEMENT EXECUTE FUNCTION risk.reject_delete();

CREATE TRIGGER claim_transitions_reject_update
  BEFORE UPDATE ON risk.claim_transitions
  FOR EACH ROW EXECUTE FUNCTION risk.reject_append_only_change();

CREATE TRIGGER claim_transitions_reject_delete
  BEFORE DELETE ON risk.claim_transitions
  FOR EACH ROW EXECUTE FUNCTION risk.reject_delete();

CREATE TRIGGER claim_transitions_reject_truncate
  BEFORE TRUNCATE ON risk.claim_transitions
  FOR EACH STATEMENT EXECUTE FUNCTION risk.reject_delete();

COMMENT ON TABLE risk.claims IS 'CONFIDENTIAL. Claims (Trust & Risk specification sections 3 and 5; OD-W6-16 open): a claim of damage, injury or defective work opened by a person on a work order, optionally naming an incident. References to the work order and its service request, the status of section 5, the decision''s outcome code and the trust-risk.claim-outcomes version that listed it, the opener; no free text, no category, no amount, no party id. Rows are never deleted; retention class risk-claim is deferred (OD-W6-14).';
COMMENT ON TABLE risk.claim_evidence IS 'CONFIDENTIAL. Evidence references of a claim (Trust & Risk invariant 5): a work order or an incident by id, never a copy; who recorded it and when. Append only, never deleted; retention class risk-claim-evidence is deferred (OD-W6-14).';
COMMENT ON TABLE risk.claim_transitions IS 'CONFIDENTIAL. The steps of a claim after OPEN: from and to status, the person, the instant and the operation id. Append only, never deleted; retention class risk-claim-transition is deferred (OD-W6-14).';
