-- 0069_identity-incident-permissions.sql (FIX-RISK-007)
-- owner: customer-identity
--
-- The permissions Trust & Risk declares for incidents (FIX-RISK-007 decision D-10; OD-W5-14: only
-- staff open an incident; ADR-0012 R11, R12, R16, R17), landed as a Customer & Identity migration
-- because only Customer & Identity writes identity rows (R11). Expand only: reference rows, no table,
-- no function, no index. Only SQL valid on PostgreSQL 16 and 18.
--
-- 1. identity.permissions: `risk.incident.open` and `risk.incident.read`, bound to no resource type
--    (the open makes a new incident; the reads name an incident or a work order, and only staff hold
--    the keys). No key carries the R18 recovery mark.
-- 2. identity.role_permissions: platform_admin holds both (R12). No technician, homeowner,
--    household-role, partner-role or other staff-role link: technicians and homeowners do not report
--    incidents until counsel names the categories (OD-W5-14). ON CONFLICT DO NOTHING keeps a replay
--    harmless, as in 0035.
INSERT INTO identity.permissions (key, resource_type, recovery_allowed)
VALUES
  ('risk.incident.open', NULL, false),
  ('risk.incident.read', NULL, false)
ON CONFLICT (key) DO NOTHING;

INSERT INTO identity.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM identity.roles r
CROSS JOIN identity.permissions p
WHERE r.key = 'platform_admin'
  AND p.key IN (
    'risk.incident.open',
    'risk.incident.read'
  )
ON CONFLICT (role_id, permission_id) DO NOTHING;
