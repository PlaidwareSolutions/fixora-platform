-- 0045_risk-deletion-decisions.sql (FIX-DIAG-008; version provisional, renumbered at merge)
-- owner: trust-risk
--
-- The Trust & Risk side of the ADR-0017 deletion protocol (FIX-DIAG-008 plan sections 3.3 to 3.5):
-- one decision row per (intent, generation) of a deleting domain, recorded by the consumer of the
-- deletion-requested event and settled by the sweep. The intent is a plain reference (no
-- cross-schema foreign key). Only SQL valid on PostgreSQL 16 and 18.
--
-- decision PENDING: no hold at the first check; window_ends_at (the intent's requested_at plus the
-- decided trust-risk.deletion-veto-window) not yet reached. CLEARED: no hold at or after
-- window_ends_at (the authoritative late check). VETOED: a hold applied. REOPENED: the hold was
-- released and a fresh generation was requested. The window is policy data: window_ends_at holds a
-- value computed from a decided version (policy_version_id); no length is written here.
CREATE TABLE risk.deletion_decisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  intent_id uuid NOT NULL,
  generation integer NOT NULL CONSTRAINT deletion_decisions_generation_check CHECK (generation >= 1),
  source_domain text NOT NULL CONSTRAINT deletion_decisions_source_domain_check
    CHECK (source_domain ~ '^[a-z][a-z0-9-]{0,63}$'),
  subject_user_id uuid NOT NULL,
  requested_at timestamptz NOT NULL,
  window_ends_at timestamptz NOT NULL,
  policy_version_id uuid NOT NULL REFERENCES risk.policy_versions (id),
  decision text NOT NULL CONSTRAINT deletion_decisions_decision_check
    CHECK (decision IN ('PENDING', 'CLEARED', 'VETOED', 'REOPENED')),
  decided_at timestamptz,
  version integer NOT NULL DEFAULT 1 CONSTRAINT deletion_decisions_version_check CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT deletion_decisions_intent_generation_key UNIQUE (intent_id, generation),
  CONSTRAINT deletion_decisions_settled_check
    CHECK ((decision = 'PENDING') = (decided_at IS NULL))
);

CREATE INDEX deletion_decisions_pending_idx ON risk.deletion_decisions (window_ends_at)
  WHERE decision = 'PENDING';
CREATE INDEX deletion_decisions_vetoed_idx ON risk.deletion_decisions (subject_user_id)
  WHERE decision = 'VETOED';

CREATE FUNCTION risk.deletion_decisions_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.intent_id IS DISTINCT FROM OLD.intent_id
    OR NEW.generation IS DISTINCT FROM OLD.generation
    OR NEW.source_domain IS DISTINCT FROM OLD.source_domain
    OR NEW.subject_user_id IS DISTINCT FROM OLD.subject_user_id
    OR NEW.requested_at IS DISTINCT FROM OLD.requested_at
    OR NEW.window_ends_at IS DISTINCT FROM OLD.window_ends_at
    OR NEW.policy_version_id IS DISTINCT FROM OLD.policy_version_id
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'risk.deletion_decisions identity columns are fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'deletion_decisions_identity_fixed';
  END IF;
  IF NOT (
    OLD.decision = NEW.decision
    OR (OLD.decision = 'PENDING' AND NEW.decision IN ('CLEARED', 'VETOED'))
    OR (OLD.decision = 'CLEARED' AND NEW.decision = 'VETOED')
    OR (OLD.decision = 'VETOED' AND NEW.decision = 'REOPENED')
  ) THEN
    RAISE EXCEPTION 'risk.deletion_decisions decision move is not permitted'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'deletion_decisions_decision_move';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER deletion_decisions_guard_update
  BEFORE UPDATE ON risk.deletion_decisions
  FOR EACH ROW EXECUTE FUNCTION risk.deletion_decisions_guard();
CREATE TRIGGER deletion_decisions_reject_delete
  BEFORE DELETE ON risk.deletion_decisions
  FOR EACH ROW EXECUTE FUNCTION risk.reject_delete();

CREATE TRIGGER deletion_decisions_reject_truncate
  BEFORE TRUNCATE ON risk.deletion_decisions
  FOR EACH STATEMENT EXECUTE FUNCTION risk.reject_delete();

COMMENT ON TABLE risk.deletion_decisions IS 'CONFIDENTIAL. Veto and clearance decisions on deletion intents of a deleting domain (ADR-0017): the intent as a plain reference, the subject user, the end of the veto window and the policy version that supplied it; no content; rows are never deleted.';
