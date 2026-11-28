-- 0080_identity-technician-credential-status-permission.sql (FIX-TECH-014; number allotted by the lead at merge: 0078 reserved first, 0080 after the claims lane)
-- owner: customer-identity
--
-- The permission Marketplace Supply declares for the technician's own credential status read
-- (FIX-TECH-014 plan decision D-2; ADR-0012 R11, R16, R17), landed as a Customer & Identity
-- migration because only Customer & Identity writes identity rows (R11). Expand only: reference
-- rows, no table, no function, no index. Only SQL valid on PostgreSQL 16 and 18.
--
-- 1. identity.permissions: 1 key, technician.self.credentials.read, organization-typed: the route
--    resolves the organization only for the caller's own technician record (in any status), so a
--    colleague's, another company's and an unknown record are refused alike. No R18 recovery mark.
-- 2. identity.role_permissions: `technician` holds it. No staff or administrator role holds it (an
--    administrator reads credentials under credential.read; staff never act as a technician).
--    ON CONFLICT DO NOTHING keeps a replay harmless.
INSERT INTO identity.permissions (key, resource_type, recovery_allowed)
VALUES
  ('technician.self.credentials.read', 'organization', false)
ON CONFLICT (key) DO NOTHING;

INSERT INTO identity.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM identity.roles r
CROSS JOIN identity.permissions p
WHERE r.key = 'technician'
  AND p.key = 'technician.self.credentials.read'
ON CONFLICT (role_id, permission_id) DO NOTHING;
