-- 0156_diagnosis-label-reading-calls.sql (FIX-DIAG-013 step 3; provisional number, 0155 belongs to #823; allotted by the lead at merge)
-- owner: diagnosis-ai
--
-- Reading an equipment label is a second use of the AI provider, beside the diagnosis analysis
-- (ADR-0016, amendment of 2026-12-25). Three changes, expand only: every existing row and every
-- writer that names no purpose stays DIAGNOSIS. Only SQL valid on PostgreSQL 16 and 18.
--
-- 1. diagnosis.ai_rollouts gains `purpose`: one version set is live, and one proposal open, per
--    environment and purpose, and a rollout only follows a row of its own purpose. The guard keeps
--    every other rule: the second person, the stale base, and no model switch without the owner's
--    approval, so no first label rollout can be activated yet (OD-DIAG-011-01).
-- 2. diagnosis.ai_provider_calls gains `purpose`. A label read is always priced: an answer without a
--    price is not recorded as one, and its read counts at the ceiling below.
-- 3. diagnosis.label_read_calls holds one row per label read, written and committed BEFORE the photo
--    is sent: a process that stops, a timeout or a cut-off answer still leaves a call that is owed. It
--    has the most the call can cost; the answer's row in ai_provider_calls has the same id and the
--    real cost. A read without one is counted at its ceiling.
--
-- label_read_calls names no photo, no value read, no person, no property and no work order.
-- Append only. Its retention class is the deferred
-- diagnosis-label-read-call (G-DIAG-RET-1).
ALTER TABLE diagnosis.ai_rollouts
  ADD COLUMN purpose text NOT NULL DEFAULT 'DIAGNOSIS' CONSTRAINT ai_rollouts_purpose_check
    CHECK (purpose IN ('DIAGNOSIS', 'LABEL_READING'));

DROP INDEX diagnosis.ai_rollouts_one_active_key;
DROP INDEX diagnosis.ai_rollouts_one_proposed_key;
CREATE UNIQUE INDEX ai_rollouts_one_active_key
  ON diagnosis.ai_rollouts (environment, purpose) WHERE status = 'ACTIVE';
CREATE UNIQUE INDEX ai_rollouts_one_proposed_key
  ON diagnosis.ai_rollouts (environment, purpose) WHERE status = 'PROPOSED';

CREATE OR REPLACE FUNCTION diagnosis.ai_rollouts_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  base_model uuid;
  base_status text;
BEGIN
  IF TG_OP IN ('DELETE', 'TRUNCATE') THEN
    RAISE EXCEPTION 'diagnosis.ai_rollouts rows are never deleted'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'ai_rollouts_no_delete';
  END IF;
  IF TG_OP = 'INSERT' THEN
    -- a row is born a proposal: nothing is ever inserted live
    IF NEW.status <> 'PROPOSED' OR NEW.version <> 1 THEN
      RAISE EXCEPTION 'diagnosis.ai_rollouts a rollout is born PROPOSED'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'ai_rollouts_born_proposed';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.environment IS DISTINCT FROM OLD.environment
    OR NEW.purpose IS DISTINCT FROM OLD.purpose
    OR NEW.kind IS DISTINCT FROM OLD.kind
    OR NEW.model_version_id IS DISTINCT FROM OLD.model_version_id
    OR NEW.prompt_version_id IS DISTINCT FROM OLD.prompt_version_id
    OR NEW.rule_version_id IS DISTINCT FROM OLD.rule_version_id
    OR NEW.base_rollout_id IS DISTINCT FROM OLD.base_rollout_id
    OR NEW.rollback_of_rollout_id IS DISTINCT FROM OLD.rollback_of_rollout_id
    OR NEW.evidence_reference IS DISTINCT FROM OLD.evidence_reference
    OR NEW.proposed_by IS DISTINCT FROM OLD.proposed_by
    OR NEW.proposed_at IS DISTINCT FROM OLD.proposed_at
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
    OR (OLD.status <> 'PROPOSED' AND (NEW.decided_by IS DISTINCT FROM OLD.decided_by
      OR NEW.decided_at IS DISTINCT FROM OLD.decided_at)) THEN
    RAISE EXCEPTION 'diagnosis.ai_rollouts identity columns are fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'ai_rollouts_identity_fixed';
  END IF;
  -- PROPOSED -> ACTIVE or DECLINED, ACTIVE -> SUPERSEDED, each once, the version by exactly one
  IF NOT ((OLD.status = 'PROPOSED' AND NEW.status IN ('ACTIVE', 'DECLINED'))
      OR (OLD.status = 'ACTIVE' AND NEW.status = 'SUPERSEDED'))
    OR NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'diagnosis.ai_rollouts a rollout moves PROPOSED to ACTIVE or DECLINED, ACTIVE to SUPERSEDED'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'ai_rollouts_transition';
  END IF;
  IF NEW.status = 'ACTIVE' THEN
    -- the row proposed against must still be the active one (it is superseded first, in the same
    -- transaction, so it reads SUPERSEDED here); a first rollout needs no active row at all
    IF NEW.base_rollout_id IS NULL THEN
      IF EXISTS (SELECT 1 FROM diagnosis.ai_rollouts r
                 WHERE r.environment = NEW.environment AND r.purpose = NEW.purpose
                   AND r.status = 'ACTIVE') THEN
        RAISE EXCEPTION 'diagnosis.ai_rollouts the rollout was proposed against another active set'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'ai_rollouts_stale_base';
      END IF;
    ELSE
      SELECT r.model_version_id, r.status INTO base_model, base_status
        FROM diagnosis.ai_rollouts r
        WHERE r.id = NEW.base_rollout_id AND r.purpose = NEW.purpose;
      IF base_status IS DISTINCT FROM 'SUPERSEDED'
        OR EXISTS (SELECT 1 FROM diagnosis.ai_rollouts r
                   WHERE r.environment = NEW.environment AND r.purpose = NEW.purpose
                   AND r.status = 'ACTIVE') THEN
        RAISE EXCEPTION 'diagnosis.ai_rollouts the rollout was proposed against another active set'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'ai_rollouts_stale_base';
      END IF;
    END IF;
    -- OD-W9-17 with OD-DIAG-011-01: a model version switch needs the owner's recorded approval, and
    -- no mechanism records it yet, so none is activated (the first rollout of an environment and
    -- purpose sets a model and is a switch too)
    IF base_model IS DISTINCT FROM NEW.model_version_id THEN
      RAISE EXCEPTION 'diagnosis.ai_rollouts a model version switch needs the owner''s approval'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'ai_rollouts_model_switch_owner_approval';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

ALTER TABLE diagnosis.ai_provider_calls
  ADD COLUMN purpose text NOT NULL DEFAULT 'DIAGNOSIS' CONSTRAINT ai_provider_calls_purpose_check
    CHECK (purpose IN ('DIAGNOSIS', 'LABEL_READING')),
  ADD CONSTRAINT ai_provider_calls_label_priced_check
    CHECK (purpose <> 'LABEL_READING' OR cost_micro_usd IS NOT NULL);

CREATE TABLE diagnosis.label_read_calls (
  id uuid PRIMARY KEY,
  model_version_id uuid NOT NULL REFERENCES diagnosis.model_versions (id),
  prompt_version_id uuid NOT NULL REFERENCES diagnosis.prompt_versions (id),
  rule_version_id uuid NOT NULL REFERENCES diagnosis.rule_versions (id),
  -- whole micro-US-dollars (1 USD = 1,000,000): the most this call can cost
  cost_ceiling_micro_usd bigint NOT NULL CONSTRAINT label_read_calls_cost_ceiling_check
    CHECK (cost_ceiling_micro_usd > 0),
  started_at timestamptz NOT NULL CONSTRAINT label_read_calls_started_at_check
    CHECK (isfinite(started_at)),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- the monthly read sums a range of started_at
CREATE INDEX label_read_calls_started_at_idx ON diagnosis.label_read_calls (started_at);

CREATE TRIGGER label_read_calls_reject_update BEFORE UPDATE ON diagnosis.label_read_calls
  FOR EACH ROW EXECUTE FUNCTION diagnosis.reject_update();
CREATE TRIGGER label_read_calls_reject_delete BEFORE DELETE ON diagnosis.label_read_calls
  FOR EACH ROW EXECUTE FUNCTION diagnosis.reject_delete();
CREATE TRIGGER label_read_calls_reject_truncate BEFORE TRUNCATE ON diagnosis.label_read_calls
  FOR EACH STATEMENT EXECUTE FUNCTION diagnosis.reject_delete();

COMMENT ON COLUMN diagnosis.ai_rollouts.purpose IS
  'What the version set is for: the diagnosis analysis, or reading an equipment label (FIX-DIAG-013). One ACTIVE and one PROPOSED row per environment and purpose.';
COMMENT ON COLUMN diagnosis.ai_provider_calls.purpose IS
  'What the call was for: the diagnosis analysis, or reading an equipment label (FIX-DIAG-013), which always has a price.';
COMMENT ON TABLE diagnosis.label_read_calls IS
  'INTERNAL. One row per equipment label read, written before the photo is sent (FIX-DIAG-013): the versions and the most the call can cost. The answer is the ai_provider_calls row with the same id; a read without one is counted at its ceiling. No photo, no value read, no person, no property. Append only.';
