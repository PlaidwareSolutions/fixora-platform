-- 0124_identity-audit-event-reveal-permission.sql (FIX-MGMT-013)
-- owner: customer-identity
--
-- The permission of the per-row reveal of an audit row's reason and summaries (founder round 31,
-- OD-PLAT-009-01 option A: "A `platform_admin` reveals one row's reason and summaries; every reveal
-- is itself audited"; plan docs/implementation/FIX-MGMT-013-plan.md D-4; ADR-0012 R11, R12, R16,
-- R17), landed as a Customer & Identity migration because only Customer & Identity writes identity
-- rows (R11). Expand only: reference rows, no table, no function, no index. Only SQL valid on
-- PostgreSQL 16 and 18.
--
-- 1. identity.permissions: `audit-event.reveal` (POST /api/v1/manage/audit/{auditId}/reveal), bound
--    to no resource type (staff hold it platform-wide, as `audit-event.read`). No R18 recovery mark.
-- 2. identity.role_permissions: platform_admin holds it (R12). No other role: `ops_agent` holds it
--    not, nor does any customer, partner or household role (OD-W8-08 A, OD-PLAT-009-01 A).
--    ON CONFLICT DO NOTHING keeps a replay harmless, as in 0084.
INSERT INTO identity.permissions (key, resource_type, recovery_allowed)
VALUES
  ('audit-event.reveal', NULL, false)
ON CONFLICT (key) DO NOTHING;

INSERT INTO identity.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM identity.roles r
CROSS JOIN identity.permissions p
WHERE r.key = 'platform_admin'
  AND p.key = 'audit-event.reveal'
ON CONFLICT (role_id, permission_id) DO NOTHING;
