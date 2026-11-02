-- 0006_identity-foundation.sql (FIX-ID-001)
-- owner: customer-identity
--
-- The Customer & Identity tables of Wave 1 in the identity schema (Customer & Identity Domain
-- Specification sections 3, 5, 6 and 12; ADR-0012 Consequences; FIX-ID-001 decisions D5 to D8 and
-- D10). Five aggregates, each written only by its domain repository through the caller's
-- Transaction: User account (users, user_profiles, auth_identity_references,
-- communication_preferences), Household (households, household_roles, household_members,
-- household_invitations), Property access (property_access_grants), Consent ledger (consent_types,
-- consents, terms_acceptances) and Role catalog (roles, permissions, role_permissions,
-- role_assignments). Foreign keys stay inside identity: a property id and a market scope id are bare
-- uuids (Data Architecture section 10). Status columns carry the section 5 states as closed sets;
-- transition rules are FIX-ID-003's. Lifecycle is recorded by business timestamps, never by soft
-- delete or by updated_at. Consents and terms acceptances are append-only, refused by identity's own
-- trigger function (a migration names only its owner's schema, so the platform audit function is
-- not reused). Every CHECK and unique constraint is named so a test can tell which one fired. Only
-- SQL valid on PostgreSQL 16 and 18 (D15). The reference rows are 0007; no permission row exists.

-- User account ----------------------------------------------------------------------------------

CREATE TABLE identity.users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  status text NOT NULL CONSTRAINT users_status_check
    CHECK (status IN ('PENDING_VERIFICATION', 'ACTIVE', 'SUSPENDED', 'CLOSED')),
  status_changed_at timestamptz NOT NULL DEFAULT now(),
  erased_at timestamptz,
  version integer NOT NULL DEFAULT 1 CONSTRAINT users_version_check CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- The deletion path reads users by status and the time they reached it.
CREATE INDEX users_status_status_changed_at_idx ON identity.users (status, status_changed_at);

-- One row per user; no personal field in Wave 1 (D7): contact fields arrive additively with the
-- first flow that uses them.
CREATE TABLE identity.user_profiles (
  user_id uuid PRIMARY KEY REFERENCES identity.users (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- A verified (provider, subject) pair maps to at most one user (section 6, invariant 1). The bounds
-- are those of platform/auth: a provider label of at most 64 characters, a subject of 1 to 256
-- characters with no control character. No claim, credential or token is stored (ADR-0012 R1).
CREATE TABLE identity.auth_identity_references (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES identity.users (id),
  provider text NOT NULL CONSTRAINT auth_identity_references_provider_check
    CHECK (length(provider) <= 64 AND provider ~ '^[A-Za-z0-9][A-Za-z0-9._-]*$'),
  subject text NOT NULL CONSTRAINT auth_identity_references_subject_check
    CHECK (length(subject) <= 256 AND subject ~ '\S' AND subject !~ '[\x01-\x1f\x7f-\x9f]'),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT auth_identity_references_provider_subject_key UNIQUE (provider, subject)
);

CREATE INDEX auth_identity_references_user_id_idx ON identity.auth_identity_references (user_id);

-- Channel and topic are keys whose vocabulary FIX-ID-002 declares; the format is fixed here.
CREATE TABLE identity.communication_preferences (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES identity.users (id),
  channel text NOT NULL CONSTRAINT communication_preferences_channel_check
    CHECK (length(channel) <= 64 AND channel ~ '^[a-z][a-z0-9]*(_[a-z0-9]+)*$'),
  topic text NOT NULL CONSTRAINT communication_preferences_topic_check
    CHECK (length(topic) <= 64 AND topic ~ '^[a-z][a-z0-9]*(_[a-z0-9]+)*$'),
  enabled boolean NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT communication_preferences_user_id_channel_topic_key UNIQUE (user_id, channel, topic)
);

-- Household ---------------------------------------------------------------------------------------

CREATE TABLE identity.households (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  version integer NOT NULL DEFAULT 1 CONSTRAINT households_version_check CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- The household-role vocabulary (ADR-0012 R13, R20): never Role rows.
CREATE TABLE identity.household_roles (
  key text PRIMARY KEY CONSTRAINT household_roles_key_check
    CHECK (length(key) <= 64 AND key ~ '^[a-z][a-z0-9]*(_[a-z0-9]+)*$'),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- The household role sits on the membership (R13); ended_at closes a membership. now() is a
-- transaction's start, so the closing UPDATE writes GREATEST(now(), started_at): a transaction
-- that began before the membership committed can still close it. Grants and assignments alike.
CREATE TABLE identity.household_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id uuid NOT NULL REFERENCES identity.households (id),
  user_id uuid NOT NULL REFERENCES identity.users (id),
  household_role text NOT NULL REFERENCES identity.household_roles (key),
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT household_members_ended_at_check CHECK (ended_at IS NULL OR ended_at >= started_at)
);

-- One active membership per household and user: FIX-ID-002's idempotent commands rely on it.
CREATE UNIQUE INDEX household_members_household_id_user_id_key
  ON identity.household_members (household_id, user_id) WHERE ended_at IS NULL;
CREATE INDEX household_members_user_id_idx ON identity.household_members (user_id);
-- R20: the promotion order (earliest start, then lowest id) and the active-owner lookup.
CREATE INDEX household_members_household_id_started_at_id_idx
  ON identity.household_members (household_id, started_at, id) WHERE ended_at IS NULL;
CREATE INDEX household_members_household_id_owner_idx
  ON identity.household_members (household_id) WHERE ended_at IS NULL AND household_role = 'owner';

-- An invitation is a child of the Household aggregate. expires_at has no default: the validity
-- period is OD-ID-002-01. The acceptance secret column is FIX-ID-002's (additive).
CREATE TABLE identity.household_invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id uuid NOT NULL REFERENCES identity.households (id),
  invited_by_user_id uuid NOT NULL REFERENCES identity.users (id),
  status text NOT NULL CONSTRAINT household_invitations_status_check
    CHECK (status IN ('CREATED', 'SENT', 'ACCEPTED', 'EXPIRED', 'REVOKED')),
  expires_at timestamptz,
  sent_at timestamptz,
  accepted_at timestamptz,
  accepted_by_user_id uuid REFERENCES identity.users (id),
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX household_invitations_household_id_idx ON identity.household_invitations (household_id);
CREATE INDEX household_invitations_invited_by_user_id_idx
  ON identity.household_invitations (invited_by_user_id);
CREATE INDEX household_invitations_accepted_by_user_id_idx
  ON identity.household_invitations (accepted_by_user_id) WHERE accepted_by_user_id IS NOT NULL;
-- The expiry job reads invitations by status and expiry.
CREATE INDEX household_invitations_status_expires_at_idx
  ON identity.household_invitations (status, expires_at);

-- Property access ---------------------------------------------------------------------------------

-- One property, one grantee: a household or a user, exactly one grantee column filled (R14).
CREATE TABLE identity.property_access_grants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id uuid NOT NULL,
  grantee_type text NOT NULL CONSTRAINT property_access_grants_grantee_type_check
    CHECK (grantee_type IN ('household', 'user')),
  household_id uuid REFERENCES identity.households (id),
  user_id uuid REFERENCES identity.users (id),
  granted_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT property_access_grants_grantee_check CHECK (
    (grantee_type = 'household' AND household_id IS NOT NULL AND user_id IS NULL)
    OR (grantee_type = 'user' AND user_id IS NOT NULL AND household_id IS NULL)
  ),
  CONSTRAINT property_access_grants_revoked_at_check
    CHECK (revoked_at IS NULL OR revoked_at >= granted_at)
);

-- One active grant per property and grantee.
CREATE UNIQUE INDEX property_access_grants_property_id_household_id_user_id_key
  ON identity.property_access_grants (property_id, household_id, user_id) NULLS NOT DISTINCT
  WHERE revoked_at IS NULL;
CREATE INDEX property_access_grants_property_id_idx ON identity.property_access_grants (property_id);
CREATE INDEX property_access_grants_household_id_idx
  ON identity.property_access_grants (household_id) WHERE household_id IS NOT NULL;
CREATE INDEX property_access_grants_user_id_idx
  ON identity.property_access_grants (user_id) WHERE user_id IS NOT NULL;

-- Consent ledger ----------------------------------------------------------------------------------

-- The consent-type vocabulary (FD-14 statement 1 and its 2026-11-02 amendment): keys only, never
-- wording (FD-14 F-1).
CREATE TABLE identity.consent_types (
  key text PRIMARY KEY CONSTRAINT consent_types_key_check
    CHECK (length(key) <= 64 AND key ~ '^[a-z][a-z0-9]*(_[a-z0-9]+)*$'),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Append-only (section 6, invariant 3). Effective consent per (user_id, consent_type, scope,
-- household_id) is the status of the record with the highest seq; a key with no record is
-- NOT_GRANTED. scope is an identifier, optionally followed by a uuid, so no personal text can
-- survive erasure in it. effective_at may be earlier than recorded_at, never later.
CREATE TABLE identity.consents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq bigint GENERATED ALWAYS AS IDENTITY,
  user_id uuid NOT NULL REFERENCES identity.users (id),
  consent_type text NOT NULL REFERENCES identity.consent_types (key),
  scope text NOT NULL CONSTRAINT consents_scope_check CHECK (
    length(scope) <= 128
    AND scope ~ '^[a-z][a-z0-9_]*(:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?$'
  ),
  household_id uuid REFERENCES identity.households (id),
  status text NOT NULL CONSTRAINT consents_status_check CHECK (status IN ('GRANTED', 'WITHDRAWN')),
  policy_or_terms_version text CONSTRAINT consents_policy_or_terms_version_check
    CHECK (length(policy_or_terms_version) <= 64 AND policy_or_terms_version ~ '\S'),
  effective_at timestamptz NOT NULL DEFAULT now(),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT consents_seq_key UNIQUE (seq),
  CONSTRAINT consents_effective_at_check CHECK (effective_at <= recorded_at)
);

CREATE INDEX consents_user_id_consent_type_scope_household_id_seq_idx
  ON identity.consents (user_id, consent_type, scope, household_id, seq);

-- Append-only; terms_version is an identifier only (OD-ID-001-01).
CREATE TABLE identity.terms_acceptances (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq bigint GENERATED ALWAYS AS IDENTITY,
  user_id uuid NOT NULL REFERENCES identity.users (id),
  terms_version text NOT NULL CONSTRAINT terms_acceptances_terms_version_check
    CHECK (length(terms_version) <= 64 AND terms_version ~ '\S'),
  accepted_at timestamptz NOT NULL DEFAULT now(),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT terms_acceptances_seq_key UNIQUE (seq),
  CONSTRAINT terms_acceptances_accepted_at_check CHECK (accepted_at <= recorded_at)
);

CREATE INDEX terms_acceptances_user_id_seq_idx ON identity.terms_acceptances (user_id, seq);

CREATE FUNCTION identity.reject_append_only_change() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION '%.% is append-only: % is not permitted', TG_TABLE_SCHEMA, TG_TABLE_NAME, TG_OP;
END;
$$;

CREATE TRIGGER consents_reject_update_delete
  BEFORE UPDATE OR DELETE ON identity.consents
  FOR EACH ROW EXECUTE FUNCTION identity.reject_append_only_change();

CREATE TRIGGER consents_reject_truncate
  BEFORE TRUNCATE ON identity.consents
  FOR EACH STATEMENT EXECUTE FUNCTION identity.reject_append_only_change();

CREATE TRIGGER terms_acceptances_reject_update_delete
  BEFORE UPDATE OR DELETE ON identity.terms_acceptances
  FOR EACH ROW EXECUTE FUNCTION identity.reject_append_only_change();

CREATE TRIGGER terms_acceptances_reject_truncate
  BEFORE TRUNCATE ON identity.terms_acceptances
  FOR EACH STATEMENT EXECUTE FUNCTION identity.reject_append_only_change();

-- Role catalog ------------------------------------------------------------------------------------

-- ADR-0012 R8: a snake_case key, a kind and one scope type. (id, scope_type) is unique so an
-- assignment's scope type must be its role's.
CREATE TABLE identity.roles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key text NOT NULL CONSTRAINT roles_key_check
    CHECK (length(key) <= 64 AND key ~ '^[a-z][a-z0-9]*(_[a-z0-9]+)*$'),
  kind text NOT NULL CONSTRAINT roles_kind_check CHECK (kind IN ('customer', 'partner', 'staff')),
  scope_type text NOT NULL CONSTRAINT roles_scope_type_check
    CHECK (scope_type IN ('platform', 'market', 'organization')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT roles_key_key UNIQUE (key),
  CONSTRAINT roles_id_scope_type_key UNIQUE (id, scope_type)
);

-- R16 to R18: the platform/auth key grammar, no resource type or exactly one, and the recovery mark
-- (none set by this requirement).
CREATE TABLE identity.permissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key text NOT NULL CONSTRAINT permissions_key_check
    CHECK (length(key) <= 128 AND key ~ '^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)+$'),
  resource_type text CONSTRAINT permissions_resource_type_check
    CHECK (length(resource_type) <= 64 AND resource_type ~ '^[a-z][a-z0-9]*(_[a-z0-9]+)*$'),
  recovery_allowed boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT permissions_key_key UNIQUE (key)
);

CREATE TABLE identity.role_permissions (
  role_id uuid NOT NULL REFERENCES identity.roles (id),
  permission_id uuid NOT NULL REFERENCES identity.permissions (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (role_id, permission_id)
);

CREATE INDEX role_permissions_permission_id_idx ON identity.role_permissions (permission_id);

-- An assignment names its scope id, none for platform (R8); revoked_at ends it.
CREATE TABLE identity.role_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES identity.users (id),
  role_id uuid NOT NULL,
  scope_type text NOT NULL CONSTRAINT role_assignments_scope_type_check
    CHECK (scope_type IN ('platform', 'market', 'organization')),
  scope_id uuid,
  assigned_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT role_assignments_scope_id_check CHECK ((scope_type = 'platform') = (scope_id IS NULL)),
  CONSTRAINT role_assignments_revoked_at_check
    CHECK (revoked_at IS NULL OR revoked_at >= assigned_at),
  CONSTRAINT role_assignments_role_id_scope_type_fkey
    FOREIGN KEY (role_id, scope_type) REFERENCES identity.roles (id, scope_type)
);

-- One active assignment per user, role and scope; a platform scope (no id) counts once.
CREATE UNIQUE INDEX role_assignments_user_id_role_id_scope_id_key
  ON identity.role_assignments (user_id, role_id, scope_id) NULLS NOT DISTINCT
  WHERE revoked_at IS NULL;
CREATE INDEX role_assignments_user_id_idx ON identity.role_assignments (user_id);
CREATE INDEX role_assignments_role_id_idx ON identity.role_assignments (role_id);

-- Data Architecture section 9 classification of every table ------------------------------------

COMMENT ON TABLE identity.users IS 'CONFIDENTIAL. User accounts (FIX-ID-001): the canonical internal user id, the section 5 status and erased_at; written only by the Customer & Identity UserAccountRepository.';
COMMENT ON TABLE identity.user_profiles IS 'CONFIDENTIAL. One profile row per user; no personal field in Wave 1 (FIX-ID-001 D7); erased with the account.';
COMMENT ON TABLE identity.auth_identity_references IS 'CONFIDENTIAL. Verified (provider, subject) pairs mapped to one internal user each; integration metadata, no claim, credential or token; erased with the account.';
COMMENT ON TABLE identity.communication_preferences IS 'CONFIDENTIAL. Per-user channel and topic preferences; erased with the account.';
COMMENT ON TABLE identity.households IS 'CONFIDENTIAL. Households (FIX-ID-001); membership, roles and invitations hang off them.';
COMMENT ON TABLE identity.household_roles IS 'INTERNAL. Household-role vocabulary (ADR-0012 R13, R20); never Role rows; seeded by 0007.';
COMMENT ON TABLE identity.household_members IS 'CONFIDENTIAL. Household memberships with the member''s household role; ended_at closes a membership.';
COMMENT ON TABLE identity.household_invitations IS 'CONFIDENTIAL. Household invitations, children of the Household aggregate; expires_at has no default (OD-ID-002-01).';
COMMENT ON TABLE identity.property_access_grants IS 'CONFIDENTIAL. Property access grants to one household or one user (ADR-0012 R14); property_id is a Home Intelligence id held without a foreign key.';
COMMENT ON TABLE identity.consent_types IS 'INTERNAL. Consent-type keys of FD-14 statement 1 and its 2026-11-02 amendment; keys only, never wording; seeded by 0007.';
COMMENT ON TABLE identity.consents IS 'CONFIDENTIAL. Append-only consent records; effective consent is the latest record by seq per (user, type, scope, household); UPDATE, DELETE and TRUNCATE are rejected.';
COMMENT ON TABLE identity.terms_acceptances IS 'CONFIDENTIAL. Append-only terms acceptances by terms version identifier; UPDATE, DELETE and TRUNCATE are rejected.';
COMMENT ON TABLE identity.roles IS 'INTERNAL. Role catalog (ADR-0012 R8): key, kind and scope type; written only by Customer & Identity migrations or commands (R11).';
COMMENT ON TABLE identity.permissions IS 'INTERNAL. Declared permissions with their resource type and recovery mark (ADR-0012 R16 to R18); written only by Customer & Identity migrations or commands (R11).';
COMMENT ON TABLE identity.role_permissions IS 'INTERNAL. Which roles hold which permissions; written only by Customer & Identity migrations or commands (R11).';
COMMENT ON TABLE identity.role_assignments IS 'CONFIDENTIAL. Role assignments of users with their scope (ADR-0012 R8); revoked_at ends an assignment.';
