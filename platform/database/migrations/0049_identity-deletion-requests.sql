-- 0049_identity-deletion-requests.sql (FIX-ID-006 Part A; version provisional, renumbered at merge)
-- owner: customer-identity
--
-- The homeowner's own deletion request (FIX-ID-006 plan D2, D5 to D8; ADR-0011 "Account deletion";
-- requirement "State Transitions"). Expand only: one table, its guard, three permission rows and the
-- homeowner grants. Only SQL valid on PostgreSQL 16 and 18. No extension is used.
--
-- identity.deletion_requests records that a user asked for account deletion and where the request
-- stands: REQUESTED -> CANCELLED | DUE, DUE -> HELD | COMPLETED, HELD -> DUE | COMPLETED. Part A moves
-- REQUESTED to CANCELLED (the user) or DUE (the AccountDeletionWorkflow, in the transaction that
-- appends USER_DELETION_DUE); HELD and COMPLETED are moved by Part B (the ADR-0017 intent protocol)
-- and are named here so no later migration has to change the CHECK. CANCELLED and COMPLETED are
-- final. At most one request per user is open (REQUESTED, DUE or HELD): a repeat is the earlier one.
-- No row is ever deleted. The row holds the internal user id and instants only, never a name,
-- address or free text. The user row is kept after erasure (anonymous internal id, FD-14 statement
-- 3), so the reference stays valid.

CREATE TABLE identity.deletion_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES identity.users (id),
  state text NOT NULL DEFAULT 'REQUESTED' CONSTRAINT deletion_requests_state_check
    CHECK (state IN ('REQUESTED', 'CANCELLED', 'DUE', 'HELD', 'COMPLETED')),
  -- how the request began: the person asked (REQUEST) or closing the account opened it (CLOSURE;
  -- counsel round 14: closing an account is a deletion request)
  origin text NOT NULL DEFAULT 'REQUEST' CONSTRAINT deletion_requests_origin_check
    CHECK (origin IN ('REQUEST', 'CLOSURE')),
  requested_at timestamptz NOT NULL,
  cancelled_at timestamptz,
  due_at timestamptz,
  completed_at timestamptz,
  version integer NOT NULL DEFAULT 1 CONSTRAINT deletion_requests_version_check CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT deletion_requests_cancelled_check CHECK ((state = 'CANCELLED') = (cancelled_at IS NOT NULL)),
  CONSTRAINT deletion_requests_completed_check CHECK ((state = 'COMPLETED') = (completed_at IS NOT NULL)),
  CONSTRAINT deletion_requests_due_check CHECK (state NOT IN ('DUE', 'HELD', 'COMPLETED') OR due_at IS NOT NULL),
  CONSTRAINT deletion_requests_not_due_check CHECK (state NOT IN ('REQUESTED', 'CANCELLED') OR due_at IS NULL)
);

CREATE UNIQUE INDEX deletion_requests_open_user_key
  ON identity.deletion_requests (user_id) WHERE state IN ('REQUESTED', 'DUE', 'HELD');
CREATE INDEX deletion_requests_user_idx ON identity.deletion_requests (user_id, requested_at);

CREATE FUNCTION identity.deletion_requests_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.user_id IS DISTINCT FROM OLD.user_id
    OR NEW.requested_at IS DISTINCT FROM OLD.requested_at
    OR NEW.origin IS DISTINCT FROM OLD.origin
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'identity.deletion_requests identity columns are fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'deletion_requests_identity_fixed';
  END IF;
  IF OLD.state IN ('CANCELLED', 'COMPLETED') THEN
    RAISE EXCEPTION 'identity.deletion_requests rows are final once CANCELLED or COMPLETED'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'deletion_requests_final';
  END IF;
  IF NOT (
    OLD.state = NEW.state
    OR (OLD.state = 'REQUESTED' AND NEW.state IN ('CANCELLED', 'DUE'))
    OR (OLD.state = 'DUE' AND NEW.state IN ('HELD', 'COMPLETED'))
    OR (OLD.state = 'HELD' AND NEW.state IN ('DUE', 'COMPLETED'))
  ) THEN
    RAISE EXCEPTION 'identity.deletion_requests state move is not permitted'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'deletion_requests_state_move';
  END IF;
  -- the instants are set once, by the move that owns them
  IF (NEW.cancelled_at IS DISTINCT FROM OLD.cancelled_at AND NOT (NEW.state = 'CANCELLED'))
    OR (NEW.completed_at IS DISTINCT FROM OLD.completed_at AND NOT (NEW.state = 'COMPLETED'))
    OR (NEW.due_at IS DISTINCT FROM OLD.due_at AND NOT (OLD.state = 'REQUESTED' AND NEW.state = 'DUE')) THEN
    RAISE EXCEPTION 'identity.deletion_requests instants move only with their own state'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'deletion_requests_instants_fixed';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER deletion_requests_guard_update
  BEFORE UPDATE ON identity.deletion_requests
  FOR EACH ROW EXECUTE FUNCTION identity.deletion_requests_guard();
CREATE TRIGGER deletion_requests_reject_delete
  BEFORE DELETE ON identity.deletion_requests
  FOR EACH ROW EXECUTE FUNCTION identity.reject_append_only_change();
CREATE TRIGGER deletion_requests_reject_truncate
  BEFORE TRUNCATE ON identity.deletion_requests
  FOR EACH STATEMENT EXECUTE FUNCTION identity.reject_append_only_change();

COMMENT ON TABLE identity.deletion_requests IS
  'A user''s own account-deletion request and its state (FIX-ID-006). Internal id and instants only; never deleted.';

-- Permissions: keys with no resource type. account.deletion.request carries the R18 recovery mark
-- and is granted to homeowner. account.deletion.cancel and account.deletion.read are OWN-CONTEXT keys
-- like account.read (ADR-0012 FIX-ID-005 D3): the Authorizer allows them to the acting user on their
-- own request in every account status, a CLOSED account included (closing opens a deletion request,
-- so its holder must be able to see and cancel it), so they are linked to no role.
INSERT INTO identity.permissions (key, resource_type, recovery_allowed)
VALUES
  ('account.deletion.request', NULL, true),
  ('account.deletion.cancel', NULL, true),
  ('account.deletion.read', NULL, false)
ON CONFLICT (key) DO NOTHING;

INSERT INTO identity.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM identity.roles r
CROSS JOIN identity.permissions p
WHERE r.key = 'homeowner'
  AND p.key = 'account.deletion.request'
ON CONFLICT (role_id, permission_id) DO NOTHING;
