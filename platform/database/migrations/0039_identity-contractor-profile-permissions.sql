-- 0039_identity-contractor-profile-permissions.sql (FIX-CON-002)
-- owner: customer-identity
--
-- The permissions Marketplace Supply declares for the company profile and the agreement acceptance
-- (FIX-CON-002 decision D-3; ADR-0012 R11, R16, R17), landed as a Customer & Identity migration
-- because only Customer & Identity writes identity rows (R11). Expand only: reference rows. Only SQL
-- valid on PostgreSQL 16 and 18.
--
-- 1. identity.permissions: `contractor.update` and `contractor.agreement.accept`, both bound to the
--    `organization` resource type (the route resolves the organization from the path, never from a
--    body). No key carries the R18 recovery mark.
-- 2. identity.role_permissions: `contractor_admin` and `platform_admin` hold `contractor.update`
--    (R17 (b), as 0032). Only `contractor_admin` holds `contractor.agreement.accept`: an acceptance
--    is the company's own act, so staff cannot record one on a company's behalf. The technician
--    holds neither. ON CONFLICT DO NOTHING keeps a replay harmless.
INSERT INTO identity.permissions (key, resource_type, recovery_allowed)
VALUES
  ('contractor.update', 'organization', false),
  ('contractor.agreement.accept', 'organization', false)
ON CONFLICT (key) DO NOTHING;

INSERT INTO identity.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM identity.roles r
CROSS JOIN identity.permissions p
WHERE (r.key IN ('contractor_admin', 'platform_admin') AND p.key = 'contractor.update')
  OR (r.key = 'contractor_admin' AND p.key = 'contractor.agreement.accept')
ON CONFLICT (role_id, permission_id) DO NOTHING;
