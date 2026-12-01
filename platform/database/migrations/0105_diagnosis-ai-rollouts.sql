-- 0105_diagnosis-ai-rollouts.sql (FIX-DIAG-011)
-- owner: diagnosis-ai
--
-- The AI rollout record (FIX-DIAG-011 plan decisions D-4 to D-12; founder round 27, OD-W9-17: one
-- version set live per environment, no market or percentage staging, evaluation evidence attached,
-- rollback a new governed change, platform_admin only; the owner personally approves each model
-- version switch; a second staff member, different from the proposer, approves each prompt or rule
-- change; a provider change is not a rollout, ADR-0016). Expand only: one table, its guard, three
-- indexes. Only SQL valid on PostgreSQL 16 and 18.
--
-- diagnosis.ai_rollouts holds one proposed set of the model, prompt and rule versions the diagnosis
-- analysis runs as in one environment. A row is born PROPOSED and is decided once: ACTIVE when a
-- user who did not propose it approves it (the command supersedes the row that was active in the
-- same transaction), or DECLINED. An ACTIVE row becomes SUPERSEDED when the next one is approved,
-- once. A rollback is a new row (kind ROLLBACK) naming the superseded row whose versions it restores.
-- At most one row per environment is ACTIVE and at most one is PROPOSED.
--
-- The database repeats three rules: the approver is not the proposer (OD-W9-17); a row is approved
-- only while the row it was proposed against is still the active one; and, until the owner's
-- approval mechanism is decided (OD-DIAG-011-01), no row whose model version differs from the active
-- row's (the first rollout of an environment included) is ever activated. No column turns human
-- review or the deterministic safety rules off (Constitution section 11): the record names versions
-- only. evidence_reference is an opaque reference to the evaluation evidence (OD-W9-14 placeholder:
-- no evaluation record exists yet; plan D-9, OD-DIAG-011-02), never free text. No other free text:
-- the reason of each step is its audit row's. Ids, codes and instants only; erasure keeps its ids
-- (FD-14 statement 3). Its retention class is the deferred diagnosis-ai-rollout (G-DIAG-RET-1).
CREATE TABLE diagnosis.ai_rollouts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  environment text NOT NULL CONSTRAINT ai_rollouts_environment_check
    CHECK (environment IN ('development', 'staging', 'production')),
  kind text NOT NULL CONSTRAINT ai_rollouts_kind_check CHECK (kind IN ('ROLLOUT', 'ROLLBACK')),
  model_version_id uuid NOT NULL REFERENCES diagnosis.model_versions (id),
  prompt_version_id uuid NOT NULL REFERENCES diagnosis.prompt_versions (id),
  rule_version_id uuid NOT NULL REFERENCES diagnosis.rule_versions (id),
  -- the row that was active when this one was proposed; null when none was
  base_rollout_id uuid REFERENCES diagnosis.ai_rollouts (id),
  -- a rollback restores the versions of an earlier, superseded row
  rollback_of_rollout_id uuid REFERENCES diagnosis.ai_rollouts (id),
  evidence_reference text NOT NULL CONSTRAINT ai_rollouts_evidence_reference_check
    CHECK (evidence_reference ~ '^[A-Za-z0-9][A-Za-z0-9._:/#-]{0,199}$'),
  status text NOT NULL DEFAULT 'PROPOSED' CONSTRAINT ai_rollouts_status_check
    CHECK (status IN ('PROPOSED', 'ACTIVE', 'SUPERSEDED', 'DECLINED')),
  -- bare user ids of Customer & Identity: no cross-schema foreign key (Data Architecture section 10)
  proposed_by uuid NOT NULL,
  proposed_at timestamptz NOT NULL DEFAULT now(),
  decided_by uuid,
  decided_at timestamptz,
  superseded_at timestamptz,
  version integer NOT NULL DEFAULT 1 CONSTRAINT ai_rollouts_version_check CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ai_rollouts_decision_check CHECK (
    (status = 'PROPOSED') = (decided_by IS NULL AND decided_at IS NULL)
    AND (decided_at IS NULL OR decided_at >= proposed_at)
  ),
  CONSTRAINT ai_rollouts_superseded_check CHECK (
    (status = 'SUPERSEDED') = (superseded_at IS NOT NULL)
    AND (superseded_at IS NULL OR superseded_at >= decided_at)
  ),
  -- OD-W9-17: the person who approves is not the person who proposed (the proposer may withdraw)
  CONSTRAINT ai_rollouts_second_person_check
    CHECK (status NOT IN ('ACTIVE', 'SUPERSEDED') OR decided_by <> proposed_by),
  CONSTRAINT ai_rollouts_rollback_check
    CHECK ((kind = 'ROLLBACK') = (rollback_of_rollout_id IS NOT NULL)),
  CONSTRAINT ai_rollouts_not_own_base_check
    CHECK (base_rollout_id IS DISTINCT FROM id AND rollback_of_rollout_id IS DISTINCT FROM id)
);

-- one version set live per environment, and one open proposal per environment
CREATE UNIQUE INDEX ai_rollouts_one_active_key
  ON diagnosis.ai_rollouts (environment) WHERE status = 'ACTIVE';
CREATE UNIQUE INDEX ai_rollouts_one_proposed_key
  ON diagnosis.ai_rollouts (environment) WHERE status = 'PROPOSED';
CREATE INDEX ai_rollouts_history_idx ON diagnosis.ai_rollouts (environment, created_at DESC, id);

CREATE FUNCTION diagnosis.ai_rollouts_guard() RETURNS trigger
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
                 WHERE r.environment = NEW.environment AND r.status = 'ACTIVE') THEN
        RAISE EXCEPTION 'diagnosis.ai_rollouts the rollout was proposed against another active set'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'ai_rollouts_stale_base';
      END IF;
    ELSE
      SELECT r.model_version_id, r.status INTO base_model, base_status
        FROM diagnosis.ai_rollouts r WHERE r.id = NEW.base_rollout_id;
      IF base_status IS DISTINCT FROM 'SUPERSEDED'
        OR EXISTS (SELECT 1 FROM diagnosis.ai_rollouts r
                   WHERE r.environment = NEW.environment AND r.status = 'ACTIVE') THEN
        RAISE EXCEPTION 'diagnosis.ai_rollouts the rollout was proposed against another active set'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'ai_rollouts_stale_base';
      END IF;
    END IF;
    -- OD-W9-17 with OD-DIAG-011-01: a model version switch needs the owner's recorded approval, and
    -- no mechanism records it yet, so none is activated (the first rollout of an environment sets a
    -- model and is a switch too)
    IF base_model IS DISTINCT FROM NEW.model_version_id THEN
      RAISE EXCEPTION 'diagnosis.ai_rollouts a model version switch needs the owner''s approval'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'ai_rollouts_model_switch_owner_approval';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER ai_rollouts_guard_write
  BEFORE INSERT OR UPDATE OR DELETE ON diagnosis.ai_rollouts
  FOR EACH ROW EXECUTE FUNCTION diagnosis.ai_rollouts_guard();

CREATE TRIGGER ai_rollouts_reject_truncate
  BEFORE TRUNCATE ON diagnosis.ai_rollouts
  FOR EACH STATEMENT EXECUTE FUNCTION diagnosis.ai_rollouts_guard();

COMMENT ON TABLE diagnosis.ai_rollouts IS
  'INTERNAL. The AI rollout record (FIX-DIAG-011, OD-W9-17): the model, prompt and rule versions the diagnosis analysis runs as, per environment; proposed by one platform administrator, approved by another; one ACTIVE row per environment; a rollback is a new row. Ids, codes, an opaque evidence reference and instants only.';
COMMENT ON COLUMN diagnosis.ai_rollouts.evidence_reference IS
  'An opaque reference to the evaluation evidence the approver reviewed (OD-W9-14: no evaluation record exists yet; OD-DIAG-011-02). Not verified by the database or the domain; never free text.';
