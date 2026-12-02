-- 0129_identity-contractor-payout-report-permission.sql (FIX-CON-010)
-- owner: customer-identity
--
-- The permission Commerce declares for the contractor company's own payout report,
-- `GetContractorPayouts` (FIX-CON-010 plan D-2, D-4; ADR-0012 R11, R16, R17), landed as a Customer &
-- Identity migration because only Customer & Identity writes identity rows (R11). Expand only:
-- reference rows, no table, no function, no index. Only SQL valid on PostgreSQL 16 and 18.
--
-- 1. identity.permissions: 1 key, contractor.payout-report.read, organization-typed: the route names
--    the company in its path, and the query answers only payouts paid to that company, with the
--    amount paid out and the status (OD-W6-20 A). No R18 recovery mark.
-- 2. identity.role_permissions: `contractor_admin` holds it. No technician (a technician's view is
--    the status of their own jobs, FIX-TECH-013) and no staff role holds it (plan D-2: the narrowest
--    reading of "financial reports require appropriate role"; register G-CON-010-1).
--    ON CONFLICT DO NOTHING keeps a replay harmless.
INSERT INTO identity.permissions (key, resource_type, recovery_allowed)
VALUES
  ('contractor.payout-report.read', 'organization', false)
ON CONFLICT (key) DO NOTHING;

INSERT INTO identity.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM identity.roles r
CROSS JOIN identity.permissions p
WHERE r.key = 'contractor_admin'
  AND p.key = 'contractor.payout-report.read'
ON CONFLICT (role_id, permission_id) DO NOTHING;
