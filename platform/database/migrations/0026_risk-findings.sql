-- 0026_risk-findings.sql (FIX-RISK-006)
-- owner: trust-risk
--
-- The RiskFinding table of the risk schema (Trust & Risk Domain Specification sections 3 and 6;
-- FIX-RISK-006 decisions D-1 to D-4). One row per recorded finding: a plain subject reference (for a
-- Diagnosis safety escalation the case id, no cross-schema foreign key), a closed kind, a severity
-- token that is `unclassified` until the founder decides the scale (OD-W2-04) and names the policy
-- version that classified the finding otherwise, the source event and cause that made it, a closed
-- status, the recording actor and a version column for concurrency. A finding holds no case
-- content: no answer, transcript, media reference, reason text or payload. Idempotency is two
-- unique keys: the operation id (a consumer passes the event id) and, when a cause is known, the
-- kind, subject and cause together, so an escalation delivered again under a new event id records
-- nothing. No row is ever deleted (reject_delete, as on the other risk tables); the content of a
-- row is fixed after insert and only status, version and updated_at change. The foreign key stays
-- inside risk. Every CHECK and unique constraint is named. Trigger functions name their tables
-- schema-qualified and set no search_path (the runner's empty search_path). Only SQL valid on
-- PostgreSQL 16 and 18.

CREATE TABLE risk.risk_findings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subject_type text NOT NULL CONSTRAINT risk_findings_subject_type_check
    CHECK (length(subject_type) <= 64 AND subject_type ~ '^[a-z][a-z0-9_-]*$'),
  subject_id text NOT NULL CONSTRAINT risk_findings_subject_id_check
    CHECK (length(subject_id) <= 256 AND subject_id ~ '^\S(.*\S)?$' AND subject_id !~ '[\x01-\x1f\x7f-\x9f]'),
  kind text NOT NULL CONSTRAINT risk_findings_kind_check CHECK (kind IN ('SAFETY_ESCALATION')),
  severity text NOT NULL DEFAULT 'unclassified' CONSTRAINT risk_findings_severity_check
    CHECK (severity ~ '^[a-z][a-z0-9_]{0,63}$'),
  policy_version_id uuid REFERENCES risk.policy_versions (id),
  source_event_id uuid,
  source_event_type text CONSTRAINT risk_findings_source_event_type_check
    CHECK (length(source_event_type) <= 128 AND source_event_type ~ '^fixora\.[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$'),
  cause_id uuid,
  operation_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'OPEN' CONSTRAINT risk_findings_status_check
    CHECK (status IN ('OPEN', 'ACKNOWLEDGED', 'CLOSED')),
  created_by_actor_type text NOT NULL CONSTRAINT risk_findings_created_by_actor_type_check
    CHECK (created_by_actor_type IN ('user', 'system')),
  created_by_actor_id uuid NOT NULL,
  version integer NOT NULL DEFAULT 1 CONSTRAINT risk_findings_version_check CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT date_trunc('milliseconds', now()),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- a classified finding names the policy version that classified it, and only then
  CONSTRAINT risk_findings_classification_check
    CHECK ((severity = 'unclassified') = (policy_version_id IS NULL)),
  -- the source event is an id and a type together or neither
  CONSTRAINT risk_findings_source_event_check
    CHECK ((source_event_id IS NULL) = (source_event_type IS NULL)),
  CONSTRAINT risk_findings_operation_id_key UNIQUE (operation_id)
);

-- One finding per kind, subject and cause (the alternative flow): a repeated escalation of the same
-- analysis under a new event id records nothing. A finding with no known cause is not constrained.
CREATE UNIQUE INDEX risk_findings_cause_key
  ON risk.risk_findings (kind, subject_type, subject_id, cause_id) WHERE cause_id IS NOT NULL;

-- The risk queue: unfinished findings, oldest first.
CREATE INDEX risk_findings_queue_idx
  ON risk.risk_findings (created_at, id) WHERE status IN ('OPEN', 'ACKNOWLEDGED');

-- Findings of one subject.
CREATE INDEX risk_findings_subject_idx ON risk.risk_findings (subject_type, subject_id);

-- Guards -------------------------------------------------------------------------------------------

-- Everything but the status, the version and the update time is fixed once the finding exists.
CREATE FUNCTION risk.guard_risk_finding_update() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF (NEW.id, NEW.subject_type, NEW.subject_id, NEW.kind, NEW.severity, NEW.policy_version_id,
      NEW.source_event_id, NEW.source_event_type, NEW.cause_id, NEW.operation_id,
      NEW.created_by_actor_type, NEW.created_by_actor_id, NEW.created_at)
     IS DISTINCT FROM
     (OLD.id, OLD.subject_type, OLD.subject_id, OLD.kind, OLD.severity, OLD.policy_version_id,
      OLD.source_event_id, OLD.source_event_type, OLD.cause_id, OLD.operation_id,
      OLD.created_by_actor_type, OLD.created_by_actor_id, OLD.created_at) THEN
    RAISE EXCEPTION 'risk.risk_findings: the content of a finding is fixed once recorded'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'risk_findings_immutable';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER risk_findings_guard_update
  BEFORE UPDATE ON risk.risk_findings
  FOR EACH ROW EXECUTE FUNCTION risk.guard_risk_finding_update();

CREATE TRIGGER risk_findings_reject_delete
  BEFORE DELETE ON risk.risk_findings
  FOR EACH ROW EXECUTE FUNCTION risk.reject_delete();

CREATE TRIGGER risk_findings_reject_truncate
  BEFORE TRUNCATE ON risk.risk_findings
  FOR EACH STATEMENT EXECUTE FUNCTION risk.reject_delete();

COMMENT ON TABLE risk.risk_findings IS 'RESTRICTED. Risk findings (Trust & Risk specification section 3): a subject reference, a closed kind, a severity that is unclassified until OD-W2-04, the source event and cause, a status and the recording actor; no case content, no media, no payload; rows are never deleted; retention is open (OD-RISK-006-01).';
