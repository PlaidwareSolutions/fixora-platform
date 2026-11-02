-- 0012_identity-invariants.sql (FIX-ID-003)
-- owner: customer-identity
--
-- The database backstop of the Customer & Identity state machines and invariants (Customer &
-- Identity Domain Specification sections 5 and 6; ADR-0012 R8 and R20; FIX-ID-003 decisions D1, D6
-- and D7). Expand only: no table, column or row is added, changed or removed. The domain's pure
-- transition functions and guards are the first line; these triggers and CHECKs make direct SQL, a
-- forgotten guard or a later command unable to bypass them. Every trigger raises SQLSTATE 23514
-- (check_violation) with a constraint name of its own, so the transaction runner reports
-- DATABASE_CONSTRAINT_VIOLATION with that name on the internal cause and the identity repositories
-- can translate it to a stable domain code (D10). The status triggers fire before the 0006 CHECKs,
-- so each lets a value outside its closed set pass unchanged and the closed-set CHECK still names
-- it. Allowed pairs are the requirement's D1 table, verbatim. No backstop ever refuses a consent
-- withdrawal (FD-14 statement 1). Every function names its tables schema-qualified and sets no
-- search_path, because it runs inside the runner's empty search_path. No environment holds identity
-- rows yet, so the new CHECKs validate nothing existing. Only SQL valid on PostgreSQL 16 and 18.

-- Account status (D1): (none) -> PENDING_VERIFICATION; PENDING_VERIFICATION -> ACTIVE (VerifyUser);
-- ACTIVE -> SUSPENDED (SuspendUser); SUSPENDED -> ACTIVE (ReinstateUser); each non-closed state ->
-- CLOSED (CloseAccount); CLOSED terminal. An update that keeps the status (erasePersonalData, a
-- version bump) is not a transition and passes.
CREATE FUNCTION identity.users_status_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.status NOT IN ('PENDING_VERIFICATION', 'ACTIVE', 'SUSPENDED', 'CLOSED') THEN
    RETURN NEW; -- users_status_check names it
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'PENDING_VERIFICATION' THEN
      RAISE EXCEPTION 'identity.users: an account is created as PENDING_VERIFICATION, not %', NEW.status
        USING ERRCODE = 'check_violation', CONSTRAINT = 'users_status_transition_check';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.status = OLD.status THEN
    RETURN NEW;
  END IF;
  IF (OLD.status, NEW.status) IN (
    ('PENDING_VERIFICATION', 'ACTIVE'),
    ('ACTIVE', 'SUSPENDED'),
    ('SUSPENDED', 'ACTIVE'),
    ('PENDING_VERIFICATION', 'CLOSED'),
    ('ACTIVE', 'CLOSED'),
    ('SUSPENDED', 'CLOSED')
  ) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'identity.users: % -> % is not an account transition', OLD.status, NEW.status
    USING ERRCODE = 'check_violation', CONSTRAINT = 'users_status_transition_check';
END;
$$;

CREATE TRIGGER users_status_guard
  BEFORE INSERT OR UPDATE ON identity.users
  FOR EACH ROW EXECUTE FUNCTION identity.users_status_guard();

-- Invitation status (D1): (none) -> CREATED; CREATED -> SENT (markInvitationSent); SENT -> ACCEPTED
-- (AcceptHouseholdInvitation); SENT -> EXPIRED (ExpireHouseholdInvitation); CREATED or SENT ->
-- REVOKED (RevokeHouseholdInvitation); ACCEPTED, EXPIRED and REVOKED terminal. An update that keeps
-- the status is not a transition and passes; household_invitations_timestamps_check still holds
-- its timestamps to the status.
CREATE FUNCTION identity.household_invitations_status_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.status NOT IN ('CREATED', 'SENT', 'ACCEPTED', 'EXPIRED', 'REVOKED') THEN
    RETURN NEW; -- household_invitations_status_check names it
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'CREATED' THEN
      RAISE EXCEPTION 'identity.household_invitations: an invitation is created as CREATED, not %', NEW.status
        USING ERRCODE = 'check_violation', CONSTRAINT = 'household_invitations_status_transition_check';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.status = OLD.status THEN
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
  RAISE EXCEPTION 'identity.household_invitations: % -> % is not an invitation transition', OLD.status, NEW.status
    USING ERRCODE = 'check_violation', CONSTRAINT = 'household_invitations_status_transition_check';
END;
$$;

CREATE TRIGGER household_invitations_status_guard
  BEFORE INSERT OR UPDATE ON identity.household_invitations
  FOR EACH ROW EXECUTE FUNCTION identity.household_invitations_status_guard();

-- sent_at is set from SENT on (a revocation keeps whatever it had); accepted_at and
-- accepted_by_user_id are set exactly when ACCEPTED; revoked_at exactly when REVOKED.
ALTER TABLE identity.household_invitations
  ADD CONSTRAINT household_invitations_timestamps_check CHECK (
    (sent_at IS NULL OR status <> 'CREATED')
    AND (sent_at IS NOT NULL OR status IN ('CREATED', 'REVOKED'))
    AND ((status = 'ACCEPTED') = (accepted_at IS NOT NULL))
    AND ((status = 'ACCEPTED') = (accepted_by_user_id IS NOT NULL))
    AND ((status = 'REVOKED') = (revoked_at IS NOT NULL))
  );

-- Memberships, property access grants and role assignments: (none) -> active -> ended. A row is
-- inserted active, and its end time, once set, never changes again (no reopening, no rewriting).
-- A row is never removed either: DELETE and TRUNCATE are refused, so the end history stays and a
-- delete cannot bypass household_members_owner_check. TG_ARGV[0] names the end column, TG_ARGV[1]
-- the constraint the refusal carries.
CREATE FUNCTION identity.lifecycle_end_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  new_end jsonb;
BEGIN
  IF TG_OP IN ('DELETE', 'TRUNCATE') THEN
    RAISE EXCEPTION '%.%: a row is never removed; it ends', TG_TABLE_SCHEMA, TG_TABLE_NAME
      USING ERRCODE = 'check_violation', CONSTRAINT = TG_ARGV[1];
  END IF;
  new_end := to_jsonb(NEW) -> TG_ARGV[0];
  IF TG_OP = 'INSERT' THEN
    IF new_end IS NOT NULL AND new_end <> 'null'::jsonb THEN
      RAISE EXCEPTION '%.%: a row is inserted active; % must be null', TG_TABLE_SCHEMA, TG_TABLE_NAME, TG_ARGV[0]
        USING ERRCODE = 'check_violation', CONSTRAINT = TG_ARGV[1];
    END IF;
    RETURN NEW;
  END IF;
  IF (to_jsonb(OLD) -> TG_ARGV[0]) <> 'null'::jsonb AND new_end IS DISTINCT FROM (to_jsonb(OLD) -> TG_ARGV[0]) THEN
    RAISE EXCEPTION '%.%: % is fixed once set', TG_TABLE_SCHEMA, TG_TABLE_NAME, TG_ARGV[0]
      USING ERRCODE = 'check_violation', CONSTRAINT = TG_ARGV[1];
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER household_members_lifecycle_guard
  BEFORE INSERT OR UPDATE OR DELETE ON identity.household_members
  FOR EACH ROW EXECUTE FUNCTION identity.lifecycle_end_guard('ended_at', 'household_members_lifecycle_check');

CREATE TRIGGER household_members_lifecycle_reject_truncate
  BEFORE TRUNCATE ON identity.household_members
  FOR EACH STATEMENT EXECUTE FUNCTION identity.lifecycle_end_guard('ended_at', 'household_members_lifecycle_check');

CREATE TRIGGER property_access_grants_lifecycle_guard
  BEFORE INSERT OR UPDATE OR DELETE ON identity.property_access_grants
  FOR EACH ROW EXECUTE FUNCTION identity.lifecycle_end_guard('revoked_at', 'property_access_grants_lifecycle_check');

CREATE TRIGGER property_access_grants_lifecycle_reject_truncate
  BEFORE TRUNCATE ON identity.property_access_grants
  FOR EACH STATEMENT EXECUTE FUNCTION identity.lifecycle_end_guard('revoked_at', 'property_access_grants_lifecycle_check');

CREATE TRIGGER role_assignments_lifecycle_guard
  BEFORE INSERT OR UPDATE OR DELETE ON identity.role_assignments
  FOR EACH ROW EXECUTE FUNCTION identity.lifecycle_end_guard('revoked_at', 'role_assignments_lifecycle_check');

CREATE TRIGGER role_assignments_lifecycle_reject_truncate
  BEFORE TRUNCATE ON identity.role_assignments
  FOR EACH STATEMENT EXECUTE FUNCTION identity.lifecycle_end_guard('revoked_at', 'role_assignments_lifecycle_check');

-- Membership and household role (D1): a membership ends only inside CloseAccount, so only once its
-- user's account is CLOSED (member removal waits for OD-ID-003-02); the household role moves only
-- member -> owner, on an active row, and only for an account that is not CLOSED (the R20 promotion
-- and the D3 1b subject rule). No demotion. CLOSED is terminal, so the status read needs no lock.
CREATE FUNCTION identity.household_members_transition_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  account_status text;
BEGIN
  SELECT u.status INTO account_status FROM identity.users AS u WHERE u.id = NEW.user_id;
  IF OLD.ended_at IS NULL AND NEW.ended_at IS NOT NULL AND account_status IS DISTINCT FROM 'CLOSED' THEN
    RAISE EXCEPTION 'identity.household_members: a membership ends only when its account closes'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'household_members_transition_check';
  END IF;
  IF NEW.household_role IS DISTINCT FROM OLD.household_role AND NOT (
    OLD.household_role = 'member' AND NEW.household_role = 'owner'
    AND OLD.ended_at IS NULL AND NEW.ended_at IS NULL
    AND account_status IS DISTINCT FROM 'CLOSED'
  ) THEN
    RAISE EXCEPTION 'identity.household_members: % -> % is not a household role transition', OLD.household_role, NEW.household_role
      USING ERRCODE = 'check_violation', CONSTRAINT = 'household_members_transition_check';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER household_members_transition_guard
  BEFORE UPDATE ON identity.household_members
  FOR EACH ROW EXECUTE FUNCTION identity.household_members_transition_guard();

-- ADR-0012 R20: a household with active members keeps an active owner. Checked after each row of an
-- INSERT or UPDATE, when the statement's own rows are visible, so the R20 closure promotes first and
-- then ends, and a member row inserted into a household with no active owner is refused. A
-- household left with no active member at all passes (it gives no access). The household row is
-- locked FOR NO KEY UPDATE first, so two transactions changing one household's members serialise
-- and the second checks the first's committed rows (each statement of the function takes a fresh
-- READ COMMITTED snapshot); a DELETE never reaches here (lifecycle_end_guard refuses it).
CREATE FUNCTION identity.household_owner_check() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  checked uuid;
BEGIN
  FOREACH checked IN ARRAY CASE
    WHEN TG_OP = 'UPDATE' AND OLD.household_id IS DISTINCT FROM NEW.household_id
      THEN ARRAY[NEW.household_id, OLD.household_id]
    ELSE ARRAY[NEW.household_id]
  END LOOP
    PERFORM 1 FROM identity.households AS h WHERE h.id = checked FOR NO KEY UPDATE;
    IF EXISTS (
      SELECT 1 FROM identity.household_members AS m
      WHERE m.household_id = checked AND m.ended_at IS NULL
    ) AND NOT EXISTS (
      SELECT 1 FROM identity.household_members AS m
      WHERE m.household_id = checked AND m.ended_at IS NULL AND m.household_role = 'owner'
    ) THEN
      RAISE EXCEPTION 'identity.household_members: a household with active members keeps an active owner'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'household_members_owner_check';
    END IF;
  END LOOP;
  RETURN NULL;
END;
$$;

CREATE TRIGGER household_members_owner_check
  AFTER INSERT OR UPDATE ON identity.household_members
  FOR EACH ROW EXECUTE FUNCTION identity.household_owner_check();

-- Invariant 4 (D7): which communication preference topics are marketing channels. The one place to
-- change when FIX-ID-002 declares the channel and topic vocabulary.
CREATE FUNCTION identity.is_marketing_topic(topic text) RETURNS boolean
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT topic = 'marketing'
$$;

-- Enabling a marketing preference needs the account marketing consent GRANTED: the latest record by
-- seq for (user, 'marketing', 'homeowner_account', no household). Disabling is always allowed. Both
-- marketing triggers lock the user row FOR NO KEY UPDATE first, as the D8 runners do, so an enable
-- and a withdrawal on any path serialise: the later one reads the earlier one's committed rows
-- (each statement of the function takes a fresh READ COMMITTED snapshot). Two non-runner writers
-- that each already hold the FOR SHARE personal-data lock can deadlock on that upgrade; PostgreSQL
-- aborts one with 40P01, a retryable unit-of-work failure, and nothing inconsistent commits.
CREATE FUNCTION identity.marketing_consent_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  latest text;
BEGIN
  IF NOT NEW.enabled OR NOT identity.is_marketing_topic(NEW.topic) THEN
    RETURN NEW;
  END IF;
  PERFORM 1 FROM identity.users AS u WHERE u.id = NEW.user_id FOR NO KEY UPDATE;
  SELECT c.status INTO latest
  FROM identity.consents AS c
  WHERE c.user_id = NEW.user_id
    AND c.consent_type = 'marketing'
    AND c.scope = 'homeowner_account'
    AND c.household_id IS NULL
  ORDER BY c.seq DESC
  LIMIT 1;
  IF latest IS DISTINCT FROM 'GRANTED' THEN
    RAISE EXCEPTION 'identity.communication_preferences: a marketing channel is enabled only with the marketing consent granted'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'communication_preferences_marketing_consent_check';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER communication_preferences_marketing_consent_guard
  BEFORE INSERT OR UPDATE ON identity.communication_preferences
  FOR EACH ROW EXECUTE FUNCTION identity.marketing_consent_guard();

-- A WITHDRAWN marketing record, at any scope and by any path, disables every enabled marketing
-- preference of its user in the same transaction (D7, fail closed). It never refuses the record.
-- The user-row lock makes it wait for a pending enable, whose row the UPDATE then sees.
CREATE FUNCTION identity.marketing_withdrawal_disable() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  PERFORM 1 FROM identity.users AS u WHERE u.id = NEW.user_id FOR NO KEY UPDATE;
  UPDATE identity.communication_preferences AS p
  SET enabled = false, updated_at = now()
  WHERE p.user_id = NEW.user_id AND p.enabled AND identity.is_marketing_topic(p.topic);
  RETURN NULL;
END;
$$;

CREATE TRIGGER consents_marketing_withdrawal_disable
  AFTER INSERT ON identity.consents
  FOR EACH ROW
  WHEN (NEW.consent_type = 'marketing' AND NEW.status = 'WITHDRAWN')
  EXECUTE FUNCTION identity.marketing_withdrawal_disable();

-- Invariant 1: a verified (provider, subject) mapping never moves to another user or changes. Rows
-- are inserted and, on erasure, deleted; never updated.
CREATE TRIGGER auth_identity_references_reject_update
  BEFORE UPDATE ON identity.auth_identity_references
  FOR EACH ROW EXECUTE FUNCTION identity.reject_append_only_change();

-- ADR-0012 R8: no organization-scoped assignment until OrganizationMembership exists (Wave 3 drops
-- this constraint in the change that adds it).
ALTER TABLE identity.role_assignments
  ADD CONSTRAINT role_assignments_scope_type_organization_check CHECK (scope_type <> 'organization');

COMMENT ON FUNCTION identity.users_status_guard() IS 'FIX-ID-003 D6: refuses an account status change outside the D1 table (users_status_transition_check).';
COMMENT ON FUNCTION identity.household_invitations_status_guard() IS 'FIX-ID-003 D6: refuses an invitation status change outside the D1 table (household_invitations_status_transition_check).';
COMMENT ON FUNCTION identity.lifecycle_end_guard() IS 'FIX-ID-003 D6: rows are inserted active, their end time, once set, is fixed, and they are never deleted or truncated (<table>_lifecycle_check).';
COMMENT ON FUNCTION identity.household_members_transition_guard() IS 'FIX-ID-003 D6: a membership ends only once its account is CLOSED; the household role moves only member -> owner on an active row of an account that is not CLOSED (household_members_transition_check).';
COMMENT ON FUNCTION identity.household_owner_check() IS 'FIX-ID-003 D6, ADR-0012 R20: a household with active members keeps an active owner (household_members_owner_check).';
COMMENT ON FUNCTION identity.is_marketing_topic(text) IS 'FIX-ID-003 D7: the communication preference topics that are marketing channels; widened by FIX-ID-002 with its vocabulary.';
COMMENT ON FUNCTION identity.marketing_consent_guard() IS 'FIX-ID-003 D6, invariant 4: a marketing preference is enabled only with the account marketing consent granted (communication_preferences_marketing_consent_check).';
COMMENT ON FUNCTION identity.marketing_withdrawal_disable() IS 'FIX-ID-003 D6, invariant 4: a WITHDRAWN marketing consent record disables the user''s marketing preferences; never refuses the record.';
