-- 0022_diagnosis-application.sql (FIX-DIAG-002)
-- owner: diagnosis-ai
--
-- Two small records the command layer needs and FIX-DIAG-001 did not create (FIX-DIAG-002 plan
-- decisions D-9 and D-10). Expand only: two tables, their guards and constraints; no existing
-- table or column changes, so the FIX-DIAG-001 repositories are untouched. Only SQL valid on
-- PostgreSQL 16 and 18. Written only by the domain's repositories through the caller's Transaction.
--
-- 1. diagnosis.case_openings: the property-context version a case was opened against (requirement
--    step 3; invariant 2 reads it for every later analysis). One row per case, written when the
--    case is created, never changed.
-- 2. diagnosis.safety_checks: the outcome of the submit-time deterministic safety check
--    (requirement step 4; ADR-0010 PE-3, PE-22; invariant 3). Append-only: one row per submit
--    operation. policy_name and policy_version are null exactly when no policy was active, in which
--    case the outcome is 'review' (fail closed). allows_result is the explicit boolean FIX-DIAG-003
--    reads (G-4): true only for an 'allow' decision, by CHECK, so no decision other than allow can
--    ever permit a result. decision_id is a bare Trust & Risk identifier (Data Architecture
--    section 10): no foreign key and no cross-schema name. reason_codes are the policy's declared
--    reason codes or the closed code NO_ACTIVE_SAFETY_POLICY; they carry no free text. The tables
--    hold references and closed codes, not personal data.
CREATE TABLE diagnosis.case_openings (
  diagnostic_case_id uuid PRIMARY KEY REFERENCES diagnosis.diagnostic_cases (id),
  property_context_version integer NOT NULL
    CONSTRAINT case_openings_property_context_version_check CHECK (property_context_version >= 1),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE diagnosis.safety_checks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  diagnostic_case_id uuid NOT NULL REFERENCES diagnosis.diagnostic_cases (id),
  operation_id uuid NOT NULL,
  policy_name text CONSTRAINT safety_checks_policy_name_check
    CHECK (policy_name ~ '^[a-z][a-z0-9._-]{0,127}$'),
  policy_version integer CONSTRAINT safety_checks_policy_version_check CHECK (policy_version >= 1),
  decision_id uuid,
  outcome text NOT NULL CONSTRAINT safety_checks_outcome_check
    CHECK (outcome IN ('allow', 'deny', 'review')),
  allows_result boolean NOT NULL,
  reason_codes text[] NOT NULL CONSTRAINT safety_checks_reason_codes_check
    CHECK (cardinality(reason_codes) BETWEEN 1 AND 16),
  evaluated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT safety_checks_operation_key UNIQUE (diagnostic_case_id, operation_id),
  CONSTRAINT safety_checks_allows_result_check CHECK (allows_result = (outcome = 'allow')),
  CONSTRAINT safety_checks_policy_present_check CHECK (
    (policy_name IS NULL) = (policy_version IS NULL)
    AND (policy_name IS NULL) = (decision_id IS NULL)
    AND (policy_name IS NOT NULL OR outcome = 'review')
  )
);

CREATE INDEX safety_checks_case_evaluated_at_idx
  ON diagnosis.safety_checks (diagnostic_case_id, evaluated_at DESC, id);

CREATE TRIGGER case_openings_reject_update BEFORE UPDATE ON diagnosis.case_openings
  FOR EACH ROW EXECUTE FUNCTION diagnosis.reject_update();
CREATE TRIGGER case_openings_reject_delete BEFORE DELETE ON diagnosis.case_openings
  FOR EACH ROW EXECUTE FUNCTION diagnosis.reject_delete();
CREATE TRIGGER case_openings_reject_truncate BEFORE TRUNCATE ON diagnosis.case_openings
  FOR EACH STATEMENT EXECUTE FUNCTION diagnosis.reject_delete();

CREATE TRIGGER safety_checks_reject_update BEFORE UPDATE ON diagnosis.safety_checks
  FOR EACH ROW EXECUTE FUNCTION diagnosis.reject_update();
CREATE TRIGGER safety_checks_reject_delete BEFORE DELETE ON diagnosis.safety_checks
  FOR EACH ROW EXECUTE FUNCTION diagnosis.reject_delete();
CREATE TRIGGER safety_checks_reject_truncate BEFORE TRUNCATE ON diagnosis.safety_checks
  FOR EACH STATEMENT EXECUTE FUNCTION diagnosis.reject_delete();

COMMENT ON TABLE diagnosis.case_openings IS 'INTERNAL. The property-context version a diagnostic case was opened against (FIX-DIAG-002 D-9). Append-only.';
COMMENT ON TABLE diagnosis.safety_checks IS 'INTERNAL. The submit-time deterministic safety check of a case: the Trust & Risk decision reference and the explicit allows_result boolean (FIX-DIAG-002 D-10). Append-only.';
