-- 0110_identity-ecosystem-permissions.sql (FIX-ECO-002)
-- owner: customer-identity
--
-- The permissions Ecosystem Platform declares for its staff routes under /api/v1/manage/partners and
-- /api/v1/manage/integrations (FIX-ECO-002 plan section 6; ADR-0012 R11, R12, R16, R17), landed as a
-- Customer & Identity migration because only Customer & Identity writes identity rows (R11). The
-- file number is provisional: the lead renumbers it at merge (a file rename and this header line
-- only; no other statement names the number). Expand only: reference rows, no table, no function,
-- no index. Only SQL valid on PostgreSQL 16 and 18.
--
-- 1. identity.permissions: seven platform keys, bound to no resource type. None carries an R18
--    recovery mark.
-- 2. identity.role_permissions: platform_admin holds all seven (R12, until FIX-MGMT-001 settles
--    OD-0012-3). No other role holds any (deny by default): ops_agent, customer, partner and
--    household roles hold none. ON CONFLICT DO NOTHING keeps a replay harmless.
INSERT INTO identity.permissions (key, resource_type, recovery_allowed)
VALUES
  ('ecosystem.partner.create', NULL, false),
  ('ecosystem.partner.read', NULL, false),
  ('ecosystem.integration.read', NULL, false),
  ('ecosystem.integration.configure', NULL, false),
  ('ecosystem.integration.state.change', NULL, false),
  ('ecosystem.entitlement.change', NULL, false),
  ('ecosystem.external-identifier.map', NULL, false)
ON CONFLICT (key) DO NOTHING;

INSERT INTO identity.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM identity.roles r
CROSS JOIN identity.permissions p
WHERE r.key = 'platform_admin'
  AND p.key IN (
    'ecosystem.partner.create',
    'ecosystem.partner.read',
    'ecosystem.integration.read',
    'ecosystem.integration.configure',
    'ecosystem.integration.state.change',
    'ecosystem.entitlement.change',
    'ecosystem.external-identifier.map'
  )
ON CONFLICT (role_id, permission_id) DO NOTHING;
