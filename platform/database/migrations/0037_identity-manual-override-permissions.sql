-- 0037_identity-manual-override-permissions.sql (FIX-RISK-012)
-- owner: customer-identity
--
-- The permissions Trust & Risk declares for manual overrides (FIX-RISK-012 decision D-5; ADR-0012
-- R11, R12, R16, R17), landed as a Customer & Identity migration because only Customer & Identity
-- writes identity rows (R11). Expand only: reference rows, no table, no function, no index. Only SQL
-- valid on PostgreSQL 16 and 18.
--
-- 1. identity.permissions: `risk.manual-override.create` and `risk.manual-override.read`, bound to
--    no resource type (the create names the block it governs in its body and the command checks it;
--    the read names a subject, not a resource). No key carries the R18 recovery mark.
-- 2. identity.role_permissions: platform_admin holds both (R12). No homeowner, household-role,
--    partner-role or other staff-role link. ON CONFLICT DO NOTHING keeps a replay harmless, as in
--    0020, 0024, 0027 and 0035.
INSERT INTO identity.permissions (key, resource_type, recovery_allowed)
VALUES
  ('risk.manual-override.create', NULL, false),
  ('risk.manual-override.read', NULL, false)
ON CONFLICT (key) DO NOTHING;

INSERT INTO identity.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM identity.roles r
CROSS JOIN identity.permissions p
WHERE r.key = 'platform_admin'
  AND p.key IN (
    'risk.manual-override.create',
    'risk.manual-override.read'
  )
ON CONFLICT (role_id, permission_id) DO NOTHING;
