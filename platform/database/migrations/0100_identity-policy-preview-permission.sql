-- 0100_identity-policy-preview-permission.sql (FIX-RISK-014)
-- owner: customer-identity
--
-- The permission Trust & Risk declares for the staff policy preview (FIX-RISK-014 decision D-9;
-- FIX-RISK-002 hand-off H-12; OD-W8-21 A; ADR-0012 R11, R12, R17), landed as a Customer & Identity
-- migration because only Customer & Identity writes identity rows (R11). Expand only: reference
-- rows, no table, no function, no index. Only SQL valid on PostgreSQL 16 and 18.
--
-- 1. identity.permissions: `policy.preview`, bound to no resource type (a preview names a declared
--    policy and a subject reference, not a stored resource). No R18 recovery mark.
-- 2. identity.role_permissions: platform_admin holds it (R12). No technician, homeowner,
--    household-role, partner-role or other staff-role link: `ops_agent` holds no policy action
--    (OD-W8-03 B). ON CONFLICT DO NOTHING keeps a replay harmless, as in 0035.
INSERT INTO identity.permissions (key, resource_type, recovery_allowed)
VALUES
  ('policy.preview', NULL, false)
ON CONFLICT (key) DO NOTHING;

INSERT INTO identity.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM identity.roles r
CROSS JOIN identity.permissions p
WHERE r.key = 'platform_admin'
  AND p.key IN (
    'policy.preview'
  )
ON CONFLICT (role_id, permission_id) DO NOTHING;
