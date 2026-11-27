-- 0076_identity-claim-permissions.sql (FIX-RISK-009)
-- owner: customer-identity
--
-- The permissions Trust & Risk declares for claims (FIX-RISK-009 decision D-10; OD-W6-16 placeholder:
-- staff only; ADR-0012 R11, R12, R16, R17), landed as a Customer & Identity migration because only
-- Customer & Identity writes identity rows (R11). Expand only: reference rows, no table, no function,
-- no index. Only SQL valid on PostgreSQL 16 and 18.
--
-- 1. identity.permissions: `risk.claim.open`, `risk.claim.progress`, `risk.claim.decide` and
--    `risk.claim.read`, bound to no resource type (the open makes a new claim; the other keys name a
--    claim, a work order or a state, and only staff hold them). No key carries the R18 recovery mark.
-- 2. identity.role_permissions: platform_admin holds all four (R12). No technician, homeowner,
--    household-role, partner-role or other staff-role link. ON CONFLICT DO NOTHING keeps a replay
--    harmless, as in 0035.
INSERT INTO identity.permissions (key, resource_type, recovery_allowed)
VALUES
  ('risk.claim.open', NULL, false),
  ('risk.claim.progress', NULL, false),
  ('risk.claim.decide', NULL, false),
  ('risk.claim.read', NULL, false)
ON CONFLICT (key) DO NOTHING;

INSERT INTO identity.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM identity.roles r
CROSS JOIN identity.permissions p
WHERE r.key = 'platform_admin'
  AND p.key IN (
    'risk.claim.open',
    'risk.claim.progress',
    'risk.claim.decide',
    'risk.claim.read'
  )
ON CONFLICT (role_id, permission_id) DO NOTHING;
