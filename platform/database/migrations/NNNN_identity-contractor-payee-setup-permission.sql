-- NNNN_identity-contractor-payee-setup-permission.sql (FIX-CON-013 Part 2)
-- owner: customer-identity
--
-- The permission Commerce declares for a contractor company that starts its own setup at the payment provider, or
-- gets a new address for it (`StartOwnPayeeSetup`, `RenewOwnPayeeSetupAddress`; owner decision 2026-12-24,
-- OD-W6-21 option B; ADR-0012 R11, R16, R17), landed as a Customer & Identity migration because only Customer &
-- Identity writes identity rows (R11). Expand only: reference rows, no table, no function, no index. Only SQL
-- valid on PostgreSQL 16 and 18.
--
-- 1. identity.permissions: 1 key, payee.onboard-own, organization-typed: the route names the company in its path.
--    No R18 recovery mark.
-- 2. identity.role_permissions: `contractor_admin` holds it. No technician and no staff role: staff act for a
--    company they do not belong to, with `payee.onboard`. ON CONFLICT DO NOTHING keeps a replay harmless.
INSERT INTO identity.permissions (key, resource_type, recovery_allowed)
VALUES
  ('payee.onboard-own', 'organization', false)
ON CONFLICT (key) DO NOTHING;

INSERT INTO identity.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM identity.roles r
CROSS JOIN identity.permissions p
WHERE r.key = 'contractor_admin'
  AND p.key = 'payee.onboard-own'
ON CONFLICT (role_id, permission_id) DO NOTHING;
