-- 0051_identity-export-requests.sql (FIX-ID-006 Part C; version provisional, renumbered at merge)
-- owner: customer-identity
--
-- The homeowner's own privacy-export request (FIX-ID-006 plan section 11; founder round 15,
-- OD-W2-08 and OD-ID-006-02). Expand only: one table, its guard and three permission rows. Only SQL
-- valid on PostgreSQL 16 and 18.
--
-- identity.export_requests records that a user asked for a copy of their data and where the request
-- stands: REQUESTED -> PREPARING | FAILED, PREPARING -> READY | FAILED, READY -> EXPIRED. FAILED and
-- EXPIRED are final. READY only ever holds a complete bundle: an export is COMPLETE or FAILED, never
-- partial. At most one request per user is open (REQUESTED or PREPARING); a READY export is kept until
-- the retention class marks it EXPIRED and the cleanup pass deletes its objects (objects_deleted_at).
-- The row holds ids, states, instants and a byte size only: never the object key (derived from the
-- id), a link or any content. No row is ever deleted.

CREATE TABLE identity.export_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES identity.users (id),
  state text NOT NULL DEFAULT 'REQUESTED' CONSTRAINT export_requests_state_check
    CHECK (state IN ('REQUESTED', 'PREPARING', 'READY', 'FAILED', 'EXPIRED')),
  requested_at timestamptz NOT NULL,
  ready_at timestamptz,
  failed_at timestamptz,
  expired_at timestamptz,
  objects_deleted_at timestamptz,
  bundle_bytes bigint CONSTRAINT export_requests_bundle_bytes_check CHECK (bundle_bytes IS NULL OR bundle_bytes > 0),
  version integer NOT NULL DEFAULT 1 CONSTRAINT export_requests_version_check CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT export_requests_ready_check
    CHECK ((state IN ('READY', 'EXPIRED')) = (ready_at IS NOT NULL AND bundle_bytes IS NOT NULL)),
  CONSTRAINT export_requests_failed_check CHECK ((state = 'FAILED') = (failed_at IS NOT NULL)),
  CONSTRAINT export_requests_expired_check CHECK ((state = 'EXPIRED') = (expired_at IS NOT NULL))
);

CREATE UNIQUE INDEX export_requests_open_user_key
  ON identity.export_requests (user_id) WHERE state IN ('REQUESTED', 'PREPARING');
CREATE INDEX export_requests_user_idx ON identity.export_requests (user_id, requested_at);
CREATE INDEX export_requests_ready_idx ON identity.export_requests (ready_at) WHERE state = 'READY';
CREATE INDEX export_requests_cleanup_idx ON identity.export_requests (user_id)
  WHERE objects_deleted_at IS NULL;
CREATE INDEX export_requests_resweep_idx ON identity.export_requests (objects_deleted_at)
  WHERE objects_deleted_at IS NOT NULL;

CREATE FUNCTION identity.export_requests_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.user_id IS DISTINCT FROM OLD.user_id
    OR NEW.requested_at IS DISTINCT FROM OLD.requested_at
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'identity.export_requests identity columns are fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'export_requests_identity_fixed';
  END IF;
  IF OLD.state IN ('FAILED', 'EXPIRED') AND NEW.state IS DISTINCT FROM OLD.state THEN
    RAISE EXCEPTION 'identity.export_requests rows are final once FAILED or EXPIRED'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'export_requests_final';
  END IF;
  IF NOT (
    OLD.state = NEW.state
    OR (OLD.state = 'REQUESTED' AND NEW.state IN ('PREPARING', 'FAILED'))
    OR (OLD.state = 'PREPARING' AND NEW.state IN ('READY', 'FAILED'))
    OR (OLD.state = 'READY' AND NEW.state = 'EXPIRED')
  ) THEN
    RAISE EXCEPTION 'identity.export_requests state move is not permitted'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'export_requests_state_move';
  END IF;
  -- the instants and the size are frozen once set (HIGH review)
  IF (OLD.ready_at IS NOT NULL AND NEW.ready_at IS DISTINCT FROM OLD.ready_at)
    OR (OLD.bundle_bytes IS NOT NULL AND NEW.bundle_bytes IS DISTINCT FROM OLD.bundle_bytes)
    OR (OLD.failed_at IS NOT NULL AND NEW.failed_at IS DISTINCT FROM OLD.failed_at)
    OR (OLD.expired_at IS NOT NULL AND NEW.expired_at IS DISTINCT FROM OLD.expired_at) THEN
    RAISE EXCEPTION 'identity.export_requests instants and size are fixed once set'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'export_requests_instants_fixed';
  END IF;
  -- the object-deleted instant is set once, and only once the objects are no longer to be downloaded:
  -- the request is EXPIRED or FAILED, or its user has been erased (erasure dominates export: a READY
  -- export of an erased user has its objects deleted too)
  IF NEW.objects_deleted_at IS DISTINCT FROM OLD.objects_deleted_at
    AND (OLD.objects_deleted_at IS NOT NULL
         OR (NEW.state NOT IN ('EXPIRED', 'FAILED')
             AND NOT EXISTS (SELECT 1 FROM identity.users u WHERE u.id = NEW.user_id AND u.erased_at IS NOT NULL))) THEN
    RAISE EXCEPTION 'identity.export_requests objects are deleted once, after expiry or failure'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'export_requests_instants_fixed';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER export_requests_guard_update
  BEFORE UPDATE ON identity.export_requests
  FOR EACH ROW EXECUTE FUNCTION identity.export_requests_guard();
CREATE TRIGGER export_requests_reject_delete
  BEFORE DELETE ON identity.export_requests
  FOR EACH ROW EXECUTE FUNCTION identity.reject_append_only_change();
CREATE TRIGGER export_requests_reject_truncate
  BEFORE TRUNCATE ON identity.export_requests
  FOR EACH STATEMENT EXECUTE FUNCTION identity.reject_append_only_change();

COMMENT ON TABLE identity.export_requests IS
  'A user''s own privacy-export request and its state (FIX-ID-006 Part C). Ids, states, instants and a size only; never deleted.';

-- Permissions: three own-context keys with no resource type (the FIX-ID-005 D3 pattern, as the deletion
-- keys of 0049), linked to no role: a CLOSED account holder may still ask for a copy of their data,
-- see its state and download it.
INSERT INTO identity.permissions (key, resource_type, recovery_allowed)
VALUES
  ('data-export.request', NULL, true),
  ('data-export.read', NULL, true),
  ('data-export.download', NULL, true)
ON CONFLICT (key) DO NOTHING;
