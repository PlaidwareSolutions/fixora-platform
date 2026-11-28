-- 0103_identity-platform-record-read-permissions.sql (FIX-PLAT-009)
-- owner: customer-identity
--
-- The two permissions of the staff reads of platform records (founder round 23, OD-W8-08 option A:
-- audit history is readable by administrators only; plan docs/implementation/FIX-PLAT-009-plan.md
-- D-7; ADR-0012 R11, R12, R16, R17), landed as a Customer & Identity migration because only
-- Customer & Identity writes identity rows (R11). Expand only: reference rows, no table, no
-- function, no index. Only SQL valid on PostgreSQL 16 and 18.
--
-- 1. identity.permissions: `audit-event.read` (GET /api/v1/manage/audit) and `job-failure.read`
--    (GET /api/v1/manage/job-failures), bound to no resource type (staff hold them platform-wide,
--    as the other staff keys). Neither carries an R18 recovery mark.
-- 2. identity.role_permissions: platform_admin holds both (R12). No other role: `ops_agent` holds
--    neither (OD-W8-03 B, OD-W8-08 A), nor does any customer, partner or household role.
--    ON CONFLICT DO NOTHING keeps a replay harmless, as in 0035.
INSERT INTO identity.permissions (key, resource_type, recovery_allowed)
VALUES
  ('audit-event.read', NULL, false),
  ('job-failure.read', NULL, false)
ON CONFLICT (key) DO NOTHING;

INSERT INTO identity.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM identity.roles r
CROSS JOIN identity.permissions p
WHERE r.key = 'platform_admin'
  AND p.key IN ('audit-event.read', 'job-failure.read')
ON CONFLICT (role_id, permission_id) DO NOTHING;
