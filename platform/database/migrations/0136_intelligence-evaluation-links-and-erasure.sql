-- 0136_intelligence-evaluation-links-and-erasure.sql (FIX-INT-004)
-- owner: intelligence
--
-- Two tables for the evaluation loop and account erasure (FIX-INT-004 plan D-8, D-9, D-13; OD-W9-14;
-- ADR-0017; FD-14 statements 1 to 3). Expand only: no existing table, guard or row changes, and
-- nothing is deleted by this migration. Only SQL valid on PostgreSQL 16 and 18.
--
-- intelligence.evaluation_links holds, for a person who granted the AI training and evaluation
-- consent, the diagnostic case they created and the service request and work order that followed
-- it, each by reference (no foreign key, no cross-schema name), so the stages of the evaluation
-- loop can be joined by identifiers. A link is written only after a live consent read, whose
-- instant it keeps. Append only for UPDATE; a row is deleted by the withdrawal and erasure paths;
-- TRUNCATE is refused.
--
-- intelligence.erasure_intents is the Intelligence tombstone of a user's account erasure. It follows
-- the account's own intent (identity.deletion_intents, by bare id) and Trust & Risk's answer to it,
-- with the guards of the FIX-ENG-004 and FIX-GROW-004 tombstones: a new tombstone is REQUESTED;
-- phase moves only REQUESTED -> CLEARED | VETOED, CLEARED -> DELETED | VETOED and VETOED ->
-- REQUESTED on a higher generation; DELETED is final; no intent row is ever deleted; at most one
-- open intent per user.

-- 1. Evaluation links ----------------------------------------------------------------------------

CREATE TABLE intelligence.evaluation_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  link_kind text NOT NULL CONSTRAINT evaluation_links_link_kind_check
    CHECK (link_kind IN ('DIAGNOSTIC_CASE', 'SERVICE_REQUEST', 'WORK_ORDER', 'ANALYSIS')),
  -- the case, service request, work order or AI analysis linked: by reference
  reference_id uuid NOT NULL,
  -- the Diagnosis & AI case the link leads to and its consenting person: by reference
  diagnostic_case_id uuid NOT NULL,
  subject_user_id uuid NOT NULL,
  -- invariant 2: the canonical event the link was derived from, by reference
  source_event_id uuid NOT NULL,
  -- OD-W9-14: the instant the consent was read live before this write
  consent_checked_at timestamptz NOT NULL CONSTRAINT evaluation_links_consent_checked_at_check
    CHECK (isfinite(consent_checked_at)),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT evaluation_links_reference_key UNIQUE (link_kind, reference_id),
  CONSTRAINT evaluation_links_case_reference_check
    CHECK (link_kind <> 'DIAGNOSTIC_CASE' OR reference_id = diagnostic_case_id)
);

CREATE INDEX evaluation_links_subject_idx ON intelligence.evaluation_links (subject_user_id);
CREATE INDEX evaluation_links_case_idx ON intelligence.evaluation_links (diagnostic_case_id);

CREATE TRIGGER evaluation_links_no_update
  BEFORE UPDATE ON intelligence.evaluation_links
  FOR EACH ROW EXECUTE FUNCTION intelligence.reject_append_only_change();
CREATE TRIGGER evaluation_links_no_truncate
  BEFORE TRUNCATE ON intelligence.evaluation_links
  FOR EACH STATEMENT EXECUTE FUNCTION intelligence.reject_truncate();

COMMENT ON TABLE intelligence.evaluation_links IS 'CONFIDENTIAL: for a person who granted the AI training and evaluation consent, the diagnostic case, service request and work order of an evaluation, by reference; deleted on withdrawal and erasure (OD-W9-14).';
COMMENT ON COLUMN intelligence.evaluation_links.subject_user_id IS 'CONFIDENTIAL: the Customer & Identity user who created the case and granted the consent; never logged.';
COMMENT ON COLUMN intelligence.evaluation_links.reference_id IS 'CONFIDENTIAL: the diagnostic case, service request, work order or AI analysis linked, by reference; never logged.';
COMMENT ON COLUMN intelligence.evaluation_links.diagnostic_case_id IS 'CONFIDENTIAL: the Diagnosis & AI case the link leads to, by reference; never logged.';
COMMENT ON COLUMN intelligence.evaluation_links.source_event_id IS 'CONFIDENTIAL: the canonical event the link was derived from, by reference; pseudonymous; never logged.';

-- 2. Erasure intents -----------------------------------------------------------------------------

CREATE TABLE intelligence.erasure_intents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Customer & Identity user: by reference
  user_id uuid NOT NULL,
  -- the account's intent (identity.deletion_intents) this one follows: by reference, set once known
  account_intent_id uuid,
  generation integer NOT NULL DEFAULT 1 CONSTRAINT erasure_intents_generation_check CHECK (generation >= 1),
  phase text NOT NULL DEFAULT 'REQUESTED' CONSTRAINT erasure_intents_phase_check
    CHECK (phase IN ('REQUESTED', 'CLEARED', 'VETOED', 'DELETED')),
  requested_at timestamptz NOT NULL CONSTRAINT erasure_intents_requested_at_check
    CHECK (isfinite(requested_at)),
  erasable_from timestamptz,
  decided_at timestamptz,
  deleted_at timestamptz,
  version integer NOT NULL DEFAULT 1 CONSTRAINT erasure_intents_version_check CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT erasure_intents_cleared_window_check
    CHECK (phase <> 'CLEARED' OR (erasable_from IS NOT NULL AND decided_at IS NOT NULL
      AND account_intent_id IS NOT NULL)),
  CONSTRAINT erasure_intents_deleted_check CHECK ((phase = 'DELETED') = (deleted_at IS NOT NULL))
);

CREATE UNIQUE INDEX erasure_intents_open_user_key
  ON intelligence.erasure_intents (user_id) WHERE phase <> 'DELETED';
CREATE UNIQUE INDEX erasure_intents_account_intent_key
  ON intelligence.erasure_intents (account_intent_id) WHERE account_intent_id IS NOT NULL;
CREATE INDEX erasure_intents_cleared_window_idx
  ON intelligence.erasure_intents (erasable_from) WHERE phase = 'CLEARED';
CREATE INDEX erasure_intents_deleted_idx
  ON intelligence.erasure_intents (deleted_at) WHERE phase = 'DELETED';

CREATE FUNCTION intelligence.erasure_intents_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.user_id IS DISTINCT FROM OLD.user_id
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
    OR (OLD.account_intent_id IS NOT NULL
      AND NEW.account_intent_id IS DISTINCT FROM OLD.account_intent_id) THEN
    RAISE EXCEPTION 'intelligence.erasure_intents identity columns are fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'erasure_intents_identity_fixed';
  END IF;
  IF OLD.phase = 'DELETED' THEN
    RAISE EXCEPTION 'intelligence.erasure_intents rows are final once DELETED'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'erasure_intents_final';
  END IF;
  IF NOT (
    OLD.phase = NEW.phase
    OR (OLD.phase = 'REQUESTED' AND NEW.phase IN ('CLEARED', 'VETOED'))
    OR (OLD.phase = 'CLEARED' AND NEW.phase IN ('DELETED', 'VETOED'))
    OR (OLD.phase = 'VETOED' AND NEW.phase = 'REQUESTED' AND NEW.generation > OLD.generation)
  ) THEN
    RAISE EXCEPTION 'intelligence.erasure_intents phase move is not permitted'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'erasure_intents_phase_move';
  END IF;
  IF NEW.generation < OLD.generation THEN
    RAISE EXCEPTION 'intelligence.erasure_intents generation only grows'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'erasure_intents_generation_order';
  END IF;
  IF NEW.erasable_from IS DISTINCT FROM OLD.erasable_from
    AND NOT ((OLD.phase = 'REQUESTED' AND NEW.phase = 'CLEARED')
             OR (OLD.phase = 'VETOED' AND NEW.phase = 'REQUESTED')) THEN
    RAISE EXCEPTION 'intelligence.erasure_intents erasable_from moves only on a clearance or a re-open'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'erasure_intents_fields_fixed';
  END IF;
  IF NEW.decided_at IS DISTINCT FROM OLD.decided_at
    AND NOT ((OLD.phase = 'REQUESTED' AND NEW.phase IN ('CLEARED', 'VETOED'))
             OR (OLD.phase = 'CLEARED' AND NEW.phase = 'VETOED')
             OR (OLD.phase = 'VETOED' AND NEW.phase = 'REQUESTED')) THEN
    RAISE EXCEPTION 'intelligence.erasure_intents decided_at moves only on a decision or a re-open'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'erasure_intents_fields_fixed';
  END IF;
  IF NEW.phase = 'REQUESTED' AND (NEW.erasable_from IS NOT NULL OR NEW.decided_at IS NOT NULL) THEN
    RAISE EXCEPTION 'intelligence.erasure_intents a REQUESTED intent carries no window and no decision'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'erasure_intents_fields_fixed';
  END IF;
  RETURN NEW;
END;
$$;

-- a tombstone is born REQUESTED; nothing can be inserted already cleared or deleted
CREATE FUNCTION intelligence.erasure_intents_insert_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.phase <> 'REQUESTED' OR NEW.erasable_from IS NOT NULL OR NEW.decided_at IS NOT NULL
    OR NEW.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'intelligence.erasure_intents a new intent is REQUESTED with no window, decision or deletion'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'erasure_intents_insert_requested';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER erasure_intents_guard_insert
  BEFORE INSERT ON intelligence.erasure_intents
  FOR EACH ROW EXECUTE FUNCTION intelligence.erasure_intents_insert_guard();
CREATE TRIGGER erasure_intents_guard_update
  BEFORE UPDATE ON intelligence.erasure_intents
  FOR EACH ROW EXECUTE FUNCTION intelligence.erasure_intents_guard();
CREATE TRIGGER erasure_intents_no_delete
  BEFORE DELETE ON intelligence.erasure_intents
  FOR EACH ROW EXECUTE FUNCTION intelligence.reject_delete();
CREATE TRIGGER erasure_intents_no_truncate
  BEFORE TRUNCATE ON intelligence.erasure_intents
  FOR EACH STATEMENT EXECUTE FUNCTION intelligence.reject_truncate();

COMMENT ON TABLE intelligence.erasure_intents IS 'CONFIDENTIAL: ADR-0017 tombstones of a user''s account erasure as Intelligence follows it; final once DELETED; never deleted.';
COMMENT ON COLUMN intelligence.erasure_intents.user_id IS 'CONFIDENTIAL: the Customer & Identity user whose intelligence records are to be erased; never logged.';
COMMENT ON COLUMN intelligence.erasure_intents.account_intent_id IS 'INTERNAL: the Customer & Identity deletion intent this tombstone follows (a bare id); never logged.';
COMMENT ON FUNCTION intelligence.erasure_intents_guard() IS 'FIX-INT-004 D-13: the phase moves of an erasure intent (the FIX-ENG-004 shape).';
COMMENT ON FUNCTION intelligence.erasure_intents_insert_guard() IS 'FIX-INT-004 D-13: a new erasure intent is REQUESTED with no window, decision or deletion instant.';
