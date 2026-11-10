-- 0044_diagnosis-deletion-intents.sql (FIX-DIAG-008; version provisional, renumbered at merge)
-- owner: diagnosis-ai
--
-- The two-phase deletion protocol of ADR-0017 on the Diagnosis side (FIX-DIAG-008 plan sections 3.2,
-- 3.6, 3.7). Expand only: two new tables and a relaxed guard. Only SQL valid on PostgreSQL 16 and 18.
--
-- 1. diagnosis.deletion_intents: the tombstone. One row records that data of one user is to be
--    deleted (a media asset, or the personal-data scope of an account deletion), why, and where the
--    protocol stands. The data itself is untouched until the hard-delete pass. state moves
--    REQUESTED -> CLEARED | VETOED, CLEARED -> DELETED | VETOED and VETOED -> REQUESTED (the hold was
--    released: a new generation with a fresh veto window, ruled by the lead under ADR-0017). DELETED
--    is final and erases the person link (user_id becomes null, FD-14 statement 2). window_ends_at is
--    set by the clearance of Trust & Risk and holds a value decided as policy data
--    (trust-risk.deletion-veto-window), never a literal here. No row is ever deleted.
-- 2. diagnosis.media_use_blocks: the small "block new use" flag of a withdrawn media consent
--    (OD-DIAG-004-01 default: keep stored data, block new use). It deletes nothing.
-- 3. diagnosis.media_assets_guard: uploaded_by stays fixed, except that the hard delete of the
--    asset erases the person link (deletion_status DELETED), as FD-14 statement 2 requires.

CREATE TABLE diagnosis.deletion_intents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid CONSTRAINT deletion_intents_user_id_check CHECK (user_id IS NOT NULL OR state = 'DELETED'),
  scope text NOT NULL CONSTRAINT deletion_intents_scope_check
    CHECK (scope IN ('MEDIA_ASSET', 'PERSONAL_DATA')),
  media_asset_id uuid REFERENCES diagnosis.media_assets (id),
  reason text NOT NULL CONSTRAINT deletion_intents_reason_check
    CHECK (reason IN ('RETENTION_EXPIRY', 'ACCOUNT_DELETION')),
  generation integer NOT NULL DEFAULT 1 CONSTRAINT deletion_intents_generation_check CHECK (generation >= 1),
  state text NOT NULL DEFAULT 'REQUESTED' CONSTRAINT deletion_intents_state_check
    CHECK (state IN ('REQUESTED', 'CLEARED', 'VETOED', 'DELETED')),
  requested_at timestamptz NOT NULL,
  window_ends_at timestamptz,
  decided_at timestamptz,
  deleted_at timestamptz,
  version integer NOT NULL DEFAULT 1 CONSTRAINT deletion_intents_version_check CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT deletion_intents_scope_asset_check
    CHECK ((scope = 'MEDIA_ASSET') = (media_asset_id IS NOT NULL)),
  CONSTRAINT deletion_intents_expiry_scope_check
    CHECK (reason <> 'RETENTION_EXPIRY' OR scope = 'MEDIA_ASSET'),
  CONSTRAINT deletion_intents_cleared_window_check
    CHECK (state <> 'CLEARED' OR (window_ends_at IS NOT NULL AND decided_at IS NOT NULL)),
  CONSTRAINT deletion_intents_deleted_check CHECK ((state = 'DELETED') = (deleted_at IS NOT NULL))
);

-- at most one open intent per asset, and per user for the personal-data scope
CREATE UNIQUE INDEX deletion_intents_open_asset_key
  ON diagnosis.deletion_intents (media_asset_id) WHERE scope = 'MEDIA_ASSET' AND state <> 'DELETED';
CREATE UNIQUE INDEX deletion_intents_open_personal_data_key
  ON diagnosis.deletion_intents (user_id) WHERE scope = 'PERSONAL_DATA' AND state <> 'DELETED';
-- the hard-delete pass and the overdue gauge
CREATE INDEX deletion_intents_cleared_window_idx
  ON diagnosis.deletion_intents (window_ends_at) WHERE state = 'CLEARED';

CREATE FUNCTION diagnosis.deletion_intents_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.scope IS DISTINCT FROM OLD.scope
    OR NEW.media_asset_id IS DISTINCT FROM OLD.media_asset_id
    OR NEW.reason IS DISTINCT FROM OLD.reason
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
    OR (NEW.user_id IS DISTINCT FROM OLD.user_id AND NEW.state <> 'DELETED') THEN
    RAISE EXCEPTION 'diagnosis.deletion_intents identity columns are fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'deletion_intents_identity_fixed';
  END IF;
  IF NOT (
    OLD.state = NEW.state
    OR (OLD.state = 'REQUESTED' AND NEW.state IN ('CLEARED', 'VETOED'))
    OR (OLD.state = 'CLEARED' AND NEW.state IN ('DELETED', 'VETOED'))
    OR (OLD.state = 'VETOED' AND NEW.state = 'REQUESTED' AND NEW.generation = OLD.generation + 1)
  ) THEN
    RAISE EXCEPTION 'diagnosis.deletion_intents state move is not permitted'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'deletion_intents_state_move';
  END IF;
  IF OLD.state = 'DELETED' THEN
    RAISE EXCEPTION 'diagnosis.deletion_intents rows are final once DELETED'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'deletion_intents_final';
  END IF;
  -- the protocol's own fields move only on the transitions that legitimately move them: the
  -- generation and the requested-at only on a re-open (VETOED to REQUESTED, which also clears the
  -- window and the decision instant), the window and the decision instant only on a clearance
  -- (REQUESTED to CLEARED) or that re-open. Within one state, and on a veto or a delete, none moves.
  IF (NEW.generation IS DISTINCT FROM OLD.generation OR NEW.requested_at IS DISTINCT FROM OLD.requested_at)
    AND NOT (OLD.state = 'VETOED' AND NEW.state = 'REQUESTED') THEN
    RAISE EXCEPTION 'diagnosis.deletion_intents generation and requested_at move only on a re-open'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'deletion_intents_fields_fixed';
  END IF;
  IF (NEW.window_ends_at IS DISTINCT FROM OLD.window_ends_at OR NEW.decided_at IS DISTINCT FROM OLD.decided_at)
    AND NOT ((OLD.state = 'REQUESTED' AND NEW.state = 'CLEARED') OR (OLD.state = 'VETOED' AND NEW.state = 'REQUESTED')) THEN
    RAISE EXCEPTION 'diagnosis.deletion_intents window and decision instant move only on a clearance or a re-open'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'deletion_intents_fields_fixed';
  END IF;
  -- a REQUESTED intent has no decision yet: a re-open clears the window and the decision instant
  IF NEW.state = 'REQUESTED' AND (NEW.window_ends_at IS NOT NULL OR NEW.decided_at IS NOT NULL) THEN
    RAISE EXCEPTION 'diagnosis.deletion_intents a REQUESTED intent carries no window and no decision instant'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'deletion_intents_fields_fixed';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER deletion_intents_guard_update
  BEFORE UPDATE ON diagnosis.deletion_intents
  FOR EACH ROW EXECUTE FUNCTION diagnosis.deletion_intents_guard();
CREATE TRIGGER deletion_intents_reject_delete BEFORE DELETE ON diagnosis.deletion_intents
  FOR EACH ROW EXECUTE FUNCTION diagnosis.reject_delete();
CREATE TRIGGER deletion_intents_reject_truncate BEFORE TRUNCATE ON diagnosis.deletion_intents
  FOR EACH STATEMENT EXECUTE FUNCTION diagnosis.reject_delete();

COMMENT ON TABLE diagnosis.deletion_intents IS
  'ADR-0017 tombstones: what is to be deleted, why and where the veto-window protocol stands. Final once DELETED.';

CREATE TABLE diagnosis.media_use_blocks (
  user_id uuid NOT NULL,
  consent_type text NOT NULL CONSTRAINT media_use_blocks_consent_type_check
    CHECK (consent_type IN ('media_capture', 'audio_narration', 'ai_training_evaluation')),
  blocked_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, consent_type)
);

COMMENT ON TABLE diagnosis.media_use_blocks IS
  'New use of a user''s media is blocked for a withdrawn consent type; stored data is kept (OD-DIAG-004-01 default).';

CREATE OR REPLACE FUNCTION diagnosis.media_assets_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.owner_domain IS DISTINCT FROM OLD.owner_domain
    OR NEW.owner_entity_type IS DISTINCT FROM OLD.owner_entity_type
    OR NEW.owner_entity_id IS DISTINCT FROM OLD.owner_entity_id
    OR NEW.bucket IS DISTINCT FROM OLD.bucket
    OR NEW.object_key IS DISTINCT FROM OLD.object_key
    OR NEW.content_type IS DISTINCT FROM OLD.content_type
    OR (NEW.uploaded_by IS DISTINCT FROM OLD.uploaded_by AND NEW.deletion_status <> 'DELETED')
    OR NEW.source_asset_id IS DISTINCT FROM OLD.source_asset_id
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'diagnosis.media_assets identity columns are fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'media_assets_identity_fixed';
  END IF;
  RETURN NEW;
END;
$$;
