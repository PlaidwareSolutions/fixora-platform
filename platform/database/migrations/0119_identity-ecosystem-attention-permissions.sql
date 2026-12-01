-- 0119_identity-ecosystem-attention-permissions.sql (FIX-ECO-005)
-- owner: customer-identity
--
-- The two permissions of the Ecosystem attention-item routes under
-- /api/v1/manage/integrations/attention-items (FIX-ECO-005 plan section 4, decision D-2; OD-W10-14 A;
-- ADR-0012 R11, R12, R16, R17), landed as a Customer & Identity migration because only Customer &
-- Identity writes identity rows (R11). Expand only: reference rows, no table, no function, no
-- index. Only SQL valid on PostgreSQL 16 and 18.
--
-- 1. identity.permissions: two platform keys, bound to no resource type. Neither carries an R18
--    recovery mark.
-- 2. identity.role_permissions: platform_admin holds both (R12, until FIX-MGMT-001 settles
--    OD-0012-3). No other role holds either (deny by default). ON CONFLICT DO NOTHING keeps a
--    replay harmless.
INSERT INTO identity.permissions (key, resource_type, recovery_allowed)
VALUES
  ('ecosystem.attention-item.read', NULL, false),
  ('ecosystem.attention-item.resolve', NULL, false)
ON CONFLICT (key) DO NOTHING;

INSERT INTO identity.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM identity.roles r
CROSS JOIN identity.permissions p
WHERE r.key = 'platform_admin'
  AND p.key IN (
    'ecosystem.attention-item.read',
    'ecosystem.attention-item.resolve'
  )
ON CONFLICT (role_id, permission_id) DO NOTHING;
