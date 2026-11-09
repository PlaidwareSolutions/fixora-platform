-- 0040_identity-organization-multi-admin.sql (FIX-CON-011)
-- owner: customer-identity
--
-- Founder decision round 8 (2026-11-08, section 5): one organization may have more than one
-- `contractor_admin` user, and FIX-CON-011 (a role change that promotes a technician) cannot work
-- while migration 0030 allows one. Expand/replace only. Only SQL valid on PostgreSQL 16 and 18.
--
-- 1. identity.role_assignments_organization_guard(): the body of 0030 without the single-administrator
--    check (`organization_admin_unique_check`). The membership rule of ADR-0012 R8
--    (`role_assignments_organization_membership_check`) is unchanged and still locks the membership
--    row FOR SHARE. The trigger itself (`role_assignments_organization_guard`) is not touched: it
--    keeps calling the same function name, now with the narrower body.
-- 2. The last-administrator rule is NOT changed. `role_assignments_admin_last_guard` (0030) still
--    refuses to revoke an active `contractor_admin` assignment unless another active one remains in
--    the organization (`organization_admin_last_check`), under the same per-organization advisory
--    lock, and still yields only to a CLOSED holder. With several administrators allowed this is
--    the rule that keeps at least one administrator in place through a role change, a removal and a
--    concurrent pair of demotions.
-- 3. identity.permissions: `organization-member.roles.change`, bound to the `organization`
--    resource type, linked to `contractor_admin` and `platform_admin` (R17 (b), as 0030's
--    `organization-member.remove`). No R18 recovery mark.
CREATE OR REPLACE FUNCTION identity.role_assignments_organization_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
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
  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION identity.role_assignments_organization_guard() IS 'FIX-ID-007, ADR-0012 R8: an organization-scoped assignment needs an active membership there (role_assignments_organization_membership_check). Several contractor_admin users per organization are allowed (founder round 8, 2026-11-08; FIX-CON-011); the last one is protected by role_assignments_admin_last_guard.';

INSERT INTO identity.permissions (key, resource_type, recovery_allowed)
VALUES ('organization-member.roles.change', 'organization', false)
ON CONFLICT (key) DO NOTHING;

INSERT INTO identity.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM identity.roles r
CROSS JOIN identity.permissions p
WHERE r.key IN ('contractor_admin', 'platform_admin')
  AND p.key = 'organization-member.roles.change'
ON CONFLICT (role_id, permission_id) DO NOTHING;
