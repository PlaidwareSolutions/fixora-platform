-- 0027_identity-risk-finding-permissions.sql (FIX-RISK-006)
-- owner: customer-identity
--
-- The permissions Trust & Risk declares for risk findings (FIX-RISK-006 decision D-9; ADR-0012 R11,
-- R12, R16, R17), landed as a Customer & Identity migration because only Customer & Identity writes
-- identity rows (R11). Expand only: reference rows, no table, no function, no index. Only SQL valid
-- on PostgreSQL 16 and 18.
--
-- 1. identity.permissions: `risk.finding.read` (the risk queue) and `risk.finding.record`
--    (RecordRiskFinding by an authorised reviewer), neither bound to a resource type (R17: the
--    read names no resource and the record creates one). No key carries the R18 recovery mark.
-- 2. identity.role_permissions: platform_admin holds both (R12). No homeowner, household-role or
--    other staff-role link. ON CONFLICT DO NOTHING keeps a replay harmless, as in 0020 and 0024.
INSERT INTO identity.permissions (key, resource_type, recovery_allowed)
VALUES
  ('risk.finding.read', NULL, false),
  ('risk.finding.record', NULL, false)
ON CONFLICT (key) DO NOTHING;

INSERT INTO identity.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM identity.roles r
CROSS JOIN identity.permissions p
WHERE r.key = 'platform_admin'
  AND p.key IN ('risk.finding.read', 'risk.finding.record')
ON CONFLICT (role_id, permission_id) DO NOTHING;
