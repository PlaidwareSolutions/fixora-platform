-- 0030_identity-organization-membership.sql (FIX-ID-007)
-- owner: customer-identity
--
-- Organization membership, partner roles and organization invitations (Customer & Identity
-- Domain Specification section 3, `OrganizationMembership`; ADR-0012 R8, R9 as amended 2026-11-07,
-- R11; FIX-ID-007 plan). Expand only: two tables, two roles, six permissions and their links, the
-- backstops of the new rules, and one replaced CHECK. Only SQL valid on PostgreSQL 16 and 18.
--
-- 1. The organization id is `supply.contractors.id` (OD-SUP-001-02, option A). It is stored here as
--    an opaque uuid with no foreign key and no read of the `supply` schema (ADR-0011, R10).
-- 2. `identity.organization_memberships`: a user, an organization, a start and an end (a row is
--    inserted active, ends once, and is never deleted). One active membership per user and
--    organization. The state is derived: active while `ended_at` is null.
-- 3. `identity.organization_invitations`: an invitation to join an organization in named partner
--    roles. The acceptance secret is stored only as the hex SHA-256 of a 256-bit random value; the
--    value itself is shown once to the inviter and kept nowhere. `expires_at` has no default and
--    is NOT NULL: the lifetime is a governed setting with no value in code (OD-W3-08).
-- 4. The role seed: `technician` and `contractor_admin`, kind partner, scope organization (R8).
-- 5. `role_assignments_scope_type_organization_check` (0012: "no organization-scoped assignment
--    until OrganizationMembership exists") is dropped and replaced by the rule of R8: an
--    organization-scoped assignment needs an active membership of the user there
--    (`role_assignments_organization_membership_check`), and a membership ends only once no
--    organization-scoped assignment of the user there is active
--    (`organization_memberships_assignment_check`).
-- 6. Administrators. The founder has not decided whether one organization may have more than one
--    `contractor_admin` user (OD-0012-2, FIX-ID-007 plan). The backstops fail closed on the
--    reading ADR-0012 already states: at most one active `contractor_admin` assignment per
--    organization (`organization_admin_unique_check`), and an active one is never revoked while
--    its holder's account is not CLOSED unless another active one exists
--    (`organization_admin_last_check`). Deciding "several administrators" drops the first of
--    these two triggers; the second then reads as the "last administrator" rule it is named for.
--    The role key is a literal here because this file is a Customer & Identity migration (R10, R11).
-- 7. The new permissions and their links (R11, R16, R17): the inviting, revoking, listing and
--    removing keys are bound to the `organization` resource type and held by `contractor_admin`
--    and `platform_admin` (R17 (b)); accepting an invitation and listing one's own memberships
--    name no resource and are held by `homeowner`, which every account holds (OD-ID-002-03).
--    `technician` holds no permission yet: the requirements that own the technician routes
--    declare them (R16).

-- Memberships -------------------------------------------------------------------------------------

CREATE TABLE identity.organization_memberships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  user_id uuid NOT NULL REFERENCES identity.users (id),
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  version integer NOT NULL DEFAULT 1
    CONSTRAINT organization_memberships_version_check CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT organization_memberships_ended_at_check CHECK (ended_at IS NULL OR ended_at >= started_at)
);

CREATE UNIQUE INDEX organization_memberships_organization_id_user_id_key
  ON identity.organization_memberships (organization_id, user_id) WHERE ended_at IS NULL;
CREATE INDEX organization_memberships_user_id_idx ON identity.organization_memberships (user_id);
CREATE INDEX organization_memberships_organization_id_started_at_id_idx
  ON identity.organization_memberships (organization_id, started_at, id) WHERE ended_at IS NULL;

-- Invitations -------------------------------------------------------------------------------------

CREATE TABLE identity.organization_invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  role_keys text[] NOT NULL
    CONSTRAINT organization_invitations_role_keys_check
    CHECK (cardinality(role_keys) >= 1 AND array_position(role_keys, NULL) IS NULL),
  invited_by_user_id uuid NOT NULL REFERENCES identity.users (id),
  secret_hash text NOT NULL
    CONSTRAINT organization_invitations_secret_hash_check CHECK (secret_hash ~ '^[0-9a-f]{64}$'),
  status text NOT NULL CONSTRAINT organization_invitations_status_check
    CHECK (status IN ('CREATED', 'SENT', 'ACCEPTED', 'EXPIRED', 'REVOKED')),
  expires_at timestamptz NOT NULL,
  sent_at timestamptz,
  accepted_at timestamptz,
  accepted_by_user_id uuid REFERENCES identity.users (id),
  revoked_at timestamptz,
  version integer NOT NULL DEFAULT 1
    CONSTRAINT organization_invitations_version_check CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT organization_invitations_secret_hash_key UNIQUE (secret_hash)
);

CREATE INDEX organization_invitations_organization_id_idx
  ON identity.organization_invitations (organization_id);
CREATE INDEX organization_invitations_invited_by_user_id_idx
  ON identity.organization_invitations (invited_by_user_id);
CREATE INDEX organization_invitations_accepted_by_user_id_idx
  ON identity.organization_invitations (accepted_by_user_id) WHERE accepted_by_user_id IS NOT NULL;
-- The expiry job reads invitations by status and expiry.
CREATE INDEX organization_invitations_status_expires_at_idx
  ON identity.organization_invitations (status, expires_at);

-- Invitation status (as household invitations, 0012): (none) -> CREATED; CREATED -> SENT (the link
-- was handed to the inviter); SENT -> ACCEPTED; SENT -> EXPIRED; CREATED or SENT -> REVOKED;
-- ACCEPTED, EXPIRED and REVOKED terminal. An update that keeps the status is not a transition.
CREATE FUNCTION identity.organization_invitations_status_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.status NOT IN ('CREATED', 'SENT', 'ACCEPTED', 'EXPIRED', 'REVOKED') THEN
    RETURN NEW; -- organization_invitations_status_check names it
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'CREATED' THEN
      RAISE EXCEPTION 'identity.organization_invitations: an invitation is created as CREATED, not %', NEW.status
        USING ERRCODE = 'check_violation', CONSTRAINT = 'organization_invitations_status_transition_check';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.status = OLD.status THEN
    -- the identity of an invitation never changes: its organization, roles, secret and expiry
    IF NEW.organization_id IS DISTINCT FROM OLD.organization_id
      OR NEW.role_keys IS DISTINCT FROM OLD.role_keys
      OR NEW.secret_hash IS DISTINCT FROM OLD.secret_hash
      OR NEW.expires_at IS DISTINCT FROM OLD.expires_at
      OR NEW.invited_by_user_id IS DISTINCT FROM OLD.invited_by_user_id THEN
      RAISE EXCEPTION 'identity.organization_invitations: an invitation''s organization, roles, secret and expiry are fixed'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'organization_invitations_status_transition_check';
    END IF;
    RETURN NEW;
  END IF;
  IF (OLD.status, NEW.status) IN (
    ('CREATED', 'SENT'),
    ('SENT', 'ACCEPTED'),
    ('SENT', 'EXPIRED'),
    ('CREATED', 'REVOKED'),
    ('SENT', 'REVOKED')
  ) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'identity.organization_invitations: % -> % is not an invitation transition', OLD.status, NEW.status
    USING ERRCODE = 'check_violation', CONSTRAINT = 'organization_invitations_status_transition_check';
END;
$$;

CREATE TRIGGER organization_invitations_status_guard
  BEFORE INSERT OR UPDATE ON identity.organization_invitations
  FOR EACH ROW EXECUTE FUNCTION identity.organization_invitations_status_guard();

-- sent_at is set from SENT on (a revocation keeps whatever it had); accepted_at and
-- accepted_by_user_id are set exactly when ACCEPTED; revoked_at exactly when REVOKED.
ALTER TABLE identity.organization_invitations
  ADD CONSTRAINT organization_invitations_timestamps_check CHECK (
    (sent_at IS NULL OR status <> 'CREATED')
    AND (sent_at IS NOT NULL OR status IN ('CREATED', 'REVOKED'))
    AND ((status = 'ACCEPTED') = (accepted_at IS NOT NULL))
    AND ((status = 'ACCEPTED') = (accepted_by_user_id IS NOT NULL))
    AND ((status = 'REVOKED') = (revoked_at IS NOT NULL))
  );

-- A row is never removed: an invitation ends in a terminal status, and the delete guard keeps the
-- history. (The deletion workflow clears personal links by its own command, FIX-ID-007 plan.)
CREATE FUNCTION identity.organization_invitations_reject_delete() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'identity.organization_invitations: a row is never removed; it ends'
    USING ERRCODE = 'check_violation', CONSTRAINT = 'organization_invitations_status_transition_check';
END;
$$;

CREATE TRIGGER organization_invitations_reject_delete
  BEFORE DELETE ON identity.organization_invitations
  FOR EACH ROW EXECUTE FUNCTION identity.organization_invitations_reject_delete();
CREATE TRIGGER organization_invitations_reject_truncate
  BEFORE TRUNCATE ON identity.organization_invitations
  FOR EACH STATEMENT EXECUTE FUNCTION identity.organization_invitations_reject_delete();

-- Membership lifecycle: inserted active, its end time once set never changes, never deleted (the
-- 0012 guard, with the end column and the constraint name of this table).
CREATE TRIGGER organization_memberships_lifecycle_guard
  BEFORE INSERT OR UPDATE OR DELETE ON identity.organization_memberships
  FOR EACH ROW EXECUTE FUNCTION identity.lifecycle_end_guard('ended_at', 'organization_memberships_lifecycle_check');
CREATE TRIGGER organization_memberships_lifecycle_reject_truncate
  BEFORE TRUNCATE ON identity.organization_memberships
  FOR EACH STATEMENT EXECUTE FUNCTION identity.lifecycle_end_guard('ended_at', 'organization_memberships_lifecycle_check');

-- Role seed and the replaced CHECK -----------------------------------------------------------------

INSERT INTO identity.roles (key, kind, scope_type)
VALUES
  ('technician', 'partner', 'organization'),
  ('contractor_admin', 'partner', 'organization')
ON CONFLICT (key) DO NOTHING;

ALTER TABLE identity.role_assignments
  DROP CONSTRAINT role_assignments_scope_type_organization_check;

-- ADR-0012 R8: an organization-scoped assignment needs an active membership of the user in that
-- organization. The membership row is locked FOR SHARE, so a concurrent end of the membership waits
-- (organization_memberships_end_guard locks it FOR UPDATE first) and a membership that has ended
-- is not found. Ending an assignment is never refused here.
CREATE FUNCTION identity.role_assignments_organization_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  admin_role uuid;
BEGIN
  IF NEW.scope_type <> 'organization' THEN
    RETURN NEW;
  END IF;
  PERFORM 1 FROM identity.organization_memberships AS m
  WHERE m.organization_id = NEW.scope_id AND m.user_id = NEW.user_id AND m.ended_at IS NULL
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'identity.role_assignments: an organization role needs an active membership in that organization'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'role_assignments_organization_membership_check';
  END IF;
  -- fail closed on the undecided several-administrators question: one active contractor_admin per organization
  SELECT r.id INTO admin_role FROM identity.roles AS r WHERE r.key = 'contractor_admin';
  IF NEW.role_id = admin_role THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('identity.organization_admin:' || NEW.scope_id::text, 0));
    IF EXISTS (
      SELECT 1 FROM identity.role_assignments AS a
      WHERE a.role_id = admin_role AND a.scope_type = 'organization' AND a.scope_id = NEW.scope_id
        AND a.revoked_at IS NULL AND a.user_id <> NEW.user_id
    ) THEN
      RAISE EXCEPTION 'identity.role_assignments: an organization has one active contractor_admin until the founder decides otherwise'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'organization_admin_unique_check';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER role_assignments_organization_guard
  BEFORE INSERT ON identity.role_assignments
  FOR EACH ROW EXECUTE FUNCTION identity.role_assignments_organization_guard();

-- The last contractor_admin is never revoked while its holder's account is not CLOSED (the closure
-- of the account itself always ends it, FD-14 statement 2). "Last" is read over active assignments
-- of the same organization, so the rule keeps its meaning if several administrators are allowed.
CREATE FUNCTION identity.role_assignments_admin_last_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  admin_role uuid;
  holder_status text;
BEGIN
  IF OLD.scope_type <> 'organization' OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT r.id INTO admin_role FROM identity.roles AS r WHERE r.key = 'contractor_admin';
  IF OLD.role_id IS DISTINCT FROM admin_role THEN
    RETURN NEW;
  END IF;
  SELECT u.status INTO holder_status FROM identity.users AS u WHERE u.id = OLD.user_id;
  IF holder_status IS NOT DISTINCT FROM 'CLOSED' THEN
    RETURN NEW;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('identity.organization_admin:' || OLD.scope_id::text, 0));
  IF NOT EXISTS (
    SELECT 1 FROM identity.role_assignments AS a
    WHERE a.role_id = admin_role AND a.scope_type = 'organization' AND a.scope_id = OLD.scope_id
      AND a.revoked_at IS NULL AND a.id <> OLD.id
  ) THEN
    RAISE EXCEPTION 'identity.role_assignments: the last contractor_admin of an organization is never revoked'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'organization_admin_last_check';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER role_assignments_admin_last_guard
  BEFORE UPDATE ON identity.role_assignments
  FOR EACH ROW EXECUTE FUNCTION identity.role_assignments_admin_last_guard();

-- A membership ends only once no organization-scoped assignment of its user there is active. The
-- membership row is locked FOR UPDATE before the read, so an assignment inserted concurrently (which
-- holds the membership FOR SHARE) is committed and visible when the check runs.
CREATE FUNCTION identity.organization_memberships_end_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.ended_at IS NOT NULL OR NEW.ended_at IS NULL THEN
    RETURN NEW;
  END IF;
  PERFORM 1 FROM identity.organization_memberships AS m WHERE m.id = OLD.id FOR UPDATE;
  IF EXISTS (
    SELECT 1 FROM identity.role_assignments AS a
    WHERE a.user_id = OLD.user_id AND a.scope_type = 'organization'
      AND a.scope_id = OLD.organization_id AND a.revoked_at IS NULL
  ) THEN
    RAISE EXCEPTION 'identity.organization_memberships: a membership ends after its organization roles'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'organization_memberships_assignment_check';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER organization_memberships_end_guard
  BEFORE UPDATE ON identity.organization_memberships
  FOR EACH ROW EXECUTE FUNCTION identity.organization_memberships_end_guard();

-- Permissions and links ------------------------------------------------------------------------------

INSERT INTO identity.permissions (key, resource_type, recovery_allowed)
VALUES
  ('organization-invitation.create', 'organization', false),
  ('organization-invitation.revoke', 'organization', false),
  ('organization-member.list', 'organization', false),
  ('organization-member.remove', 'organization', false),
  ('organization-invitation.accept', NULL, false),
  ('organization-membership.list', NULL, false)
ON CONFLICT (key) DO NOTHING;

INSERT INTO identity.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM identity.roles r
CROSS JOIN identity.permissions p
WHERE (r.key IN ('contractor_admin', 'platform_admin')
    AND p.key IN (
      'organization-invitation.create',
      'organization-invitation.revoke',
      'organization-member.list',
      'organization-member.remove'
    ))
  OR (r.key = 'homeowner'
    AND p.key IN ('organization-invitation.accept', 'organization-membership.list'))
ON CONFLICT (role_id, permission_id) DO NOTHING;

-- Classification (Data Architecture section 9) -------------------------------------------------------

COMMENT ON TABLE identity.organization_memberships IS 'CONFIDENTIAL. Organization memberships (ADR-0012 R8, R9): a user in an organization, whose id is supply.contractors.id held without a foreign key; ended_at closes a membership; written only by Customer & Identity commands.';
COMMENT ON TABLE identity.organization_invitations IS 'CONFIDENTIAL. Organization invitations in named partner roles; secret_hash is the hex SHA-256 of a single-use 256-bit secret that is never stored; expires_at has no default (OD-W3-08).';
COMMENT ON FUNCTION identity.organization_invitations_status_guard() IS 'FIX-ID-007: refuses an invitation status change outside the transition table and any change to its organization, roles, secret or expiry (organization_invitations_status_transition_check).';
COMMENT ON FUNCTION identity.organization_invitations_reject_delete() IS 'FIX-ID-007: an organization invitation is never removed (organization_invitations_status_transition_check).';
COMMENT ON FUNCTION identity.role_assignments_organization_guard() IS 'FIX-ID-007, ADR-0012 R8: an organization-scoped assignment needs an active membership there (role_assignments_organization_membership_check) and one active contractor_admin per organization (organization_admin_unique_check, fail closed on the open several-administrators decision).';
COMMENT ON FUNCTION identity.role_assignments_admin_last_guard() IS 'FIX-ID-007: the last active contractor_admin of an organization is not revoked while its holder''s account is not CLOSED (organization_admin_last_check).';
COMMENT ON FUNCTION identity.organization_memberships_end_guard() IS 'FIX-ID-007: a membership ends only once no organization-scoped assignment of its user there is active (organization_memberships_assignment_check).';
