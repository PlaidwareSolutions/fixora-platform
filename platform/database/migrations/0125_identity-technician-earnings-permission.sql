-- 0125_identity-technician-earnings-permission.sql (FIX-TECH-013)
-- owner: customer-identity
--
-- The permission Commerce declares for the technician's own earnings read, `GetTechnicianEarnings`
-- (FIX-TECH-013 plan D-4; ADR-0012 R11, R16, R17), landed as a Customer & Identity migration because
-- only Customer & Identity writes identity rows (R11). Expand only: reference rows, no table, no
-- function, no index. Only SQL valid on PostgreSQL 16 and 18.
--
-- 1. identity.permissions: 1 key, technician.self.earnings.read, organization-typed: the route names
--    the company in its path, and the query answers only the caller's own ACTIVE technician rows
--    there. Payout status only, never an amount (OD-W6-20 A under FD-11). No R18 recovery mark.
-- 2. identity.role_permissions: `technician` holds it. No contractor administrator (its view is the
--    company's payouts, FIX-CON-010) and no staff role holds it.
--    ON CONFLICT DO NOTHING keeps a replay harmless.
INSERT INTO identity.permissions (key, resource_type, recovery_allowed)
VALUES
  ('technician.self.earnings.read', 'organization', false)
ON CONFLICT (key) DO NOTHING;

INSERT INTO identity.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM identity.roles r
CROSS JOIN identity.permissions p
WHERE r.key = 'technician'
  AND p.key = 'technician.self.earnings.read'
ON CONFLICT (role_id, permission_id) DO NOTHING;
