-- 0106_identity-role-change-requests.sql (FIX-ID-009; version provisional, renumbered at merge)
-- owner: customer-identity
--
-- A second person for staff role changes (FIX-ID-009 plan decisions D-10 to D-14; founder round 23,
-- OD-W8-04 option B: a second person, different from the proposer, authorizes a staff role change).
-- Expand only: one table, its guard, two indexes and two permission rows. Only SQL valid on
-- PostgreSQL 16 and 18.
--
-- identity.role_change_requests holds one proposed change of a staff role: an assignment (ASSIGN) or
-- the revocation of an active assignment (REVOKE). A request is born PROPOSED and is decided once:
-- APPROVED by a user who is not its proposer, and for an assignment not its subject either (the
-- command applies the change in the same transaction and records the assignment), or DECLINED.
-- The database repeats only the founder's rule (OD-W8-04 B): the approver is not the proposer. No free text: the reason of each step is its audit row's. Ids,
-- codes and instants only; erasure keeps its ids (FD-14 statement 3). Its retention class is the
-- deferred identity-role-change-request (platform/retention registry, blocked by G-ID-RET-1).
CREATE TABLE identity.role_change_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CONSTRAINT role_change_requests_kind_check CHECK (kind IN ('ASSIGN', 'REVOKE')),
  user_id uuid NOT NULL REFERENCES identity.users (id),
  role_id uuid NOT NULL,
  scope_type text NOT NULL CONSTRAINT role_change_requests_scope_type_check
    CHECK (scope_type = 'platform'),
  -- a plain reference, no foreign key: a role assignment row is never deleted or truncated (its
  -- lifecycle triggers refuse both, FIX-ID-003 D6), and the command sets the id only from an
  -- assignment it has just validated (an active staff assignment) or created
  role_assignment_id uuid,
  status text NOT NULL DEFAULT 'PROPOSED' CONSTRAINT role_change_requests_status_check
    CHECK (status IN ('PROPOSED', 'APPROVED', 'DECLINED')),
  proposed_by uuid NOT NULL REFERENCES identity.users (id),
  proposed_at timestamptz NOT NULL DEFAULT now(),
  decided_by uuid REFERENCES identity.users (id),
  decided_at timestamptz,
  version integer NOT NULL DEFAULT 1 CONSTRAINT role_change_requests_version_check
    CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT role_change_requests_role_id_scope_type_fkey
    FOREIGN KEY (role_id, scope_type) REFERENCES identity.roles (id, scope_type),
  CONSTRAINT role_change_requests_decision_check CHECK (
    (status = 'PROPOSED') = (decided_by IS NULL AND decided_at IS NULL)
    AND (decided_at IS NULL OR decided_at >= proposed_at)
  ),
  -- OD-W8-04 B: the person who approves is not the person who proposed
  CONSTRAINT role_change_requests_second_person_check
    CHECK (status <> 'APPROVED' OR decided_by <> proposed_by),
  -- review round N-1, defence in depth: an approved assignment is never decided by its subject
  -- (a revocation's subject may approve it, lead ruling M-1)
  CONSTRAINT role_change_requests_assignment_subject_check
    CHECK (NOT (kind = 'ASSIGN' AND status = 'APPROVED' AND decided_by = user_id)),
  -- a revocation names its assignment from the start; an assignment names it once approved
  CONSTRAINT role_change_requests_assignment_check CHECK (
    (kind = 'REVOKE' AND role_assignment_id IS NOT NULL)
    OR (kind = 'ASSIGN' AND (status = 'APPROVED') = (role_assignment_id IS NOT NULL))
  )
);

-- one open proposal per subject, role and kind; and per revoked assignment
CREATE UNIQUE INDEX role_change_requests_open_key
  ON identity.role_change_requests (user_id, role_id, kind) WHERE status = 'PROPOSED';
CREATE INDEX role_change_requests_status_idx ON identity.role_change_requests (status, id);

CREATE FUNCTION identity.role_change_requests_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP IN ('DELETE', 'TRUNCATE') THEN
    RAISE EXCEPTION 'identity.role_change_requests rows are never deleted'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'role_change_requests_no_delete';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.kind IS DISTINCT FROM OLD.kind
    OR NEW.user_id IS DISTINCT FROM OLD.user_id
    OR NEW.role_id IS DISTINCT FROM OLD.role_id
    OR NEW.scope_type IS DISTINCT FROM OLD.scope_type
    OR NEW.proposed_by IS DISTINCT FROM OLD.proposed_by
    OR NEW.proposed_at IS DISTINCT FROM OLD.proposed_at
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
    OR (OLD.kind = 'REVOKE' AND NEW.role_assignment_id IS DISTINCT FROM OLD.role_assignment_id) THEN
    RAISE EXCEPTION 'identity.role_change_requests identity columns are fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'role_change_requests_identity_fixed';
  END IF;
  -- decided once: PROPOSED -> APPROVED or PROPOSED -> DECLINED, the version by exactly one
  IF OLD.status <> 'PROPOSED' OR NEW.status = 'PROPOSED' OR NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'identity.role_change_requests a request is decided once'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'role_change_requests_decided_once';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER role_change_requests_guard_update
  BEFORE UPDATE OR DELETE ON identity.role_change_requests
  FOR EACH ROW EXECUTE FUNCTION identity.role_change_requests_guard();

CREATE TRIGGER role_change_requests_reject_truncate
  BEFORE TRUNCATE ON identity.role_change_requests
  FOR EACH STATEMENT EXECUTE FUNCTION identity.role_change_requests_guard();

COMMENT ON TABLE identity.role_change_requests IS
  'CONFIDENTIAL. A proposed change of a staff role (FIX-ID-009, OD-W8-04 B): applied only when a user who did not propose it (and, for an assignment, is not its subject) approves it. Ids, codes and instants only.';

-- Permissions: two staff keys with no resource type and no recovery mark, held by platform_admin only
-- (R12). role-change.propose proposes an assignment or revocation of a staff role; role-change.decide
-- approves (applying it) or declines one. ops_agent holds neither (OD-W8-03 B: no role-change action).
INSERT INTO identity.permissions (key, resource_type, recovery_allowed)
VALUES
  ('role-change.propose', NULL, false),
  ('role-change.decide', NULL, false)
ON CONFLICT (key) DO NOTHING;

INSERT INTO identity.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM identity.roles r
CROSS JOIN identity.permissions p
WHERE r.key = 'platform_admin'
  AND p.key IN ('role-change.propose', 'role-change.decide')
ON CONFLICT (role_id, permission_id) DO NOTHING;
