-- 0074_identity-complaint-permissions.sql (FIX-RISK-008)
-- owner: customer-identity
--
-- The permissions Trust & Risk declares for complaints (FIX-RISK-008 decision D-13; OD-W6-15
-- placeholder: only a staff actor opens a complaint; ADR-0012 R11, R12, R16, R17), landed as a
-- Customer & Identity migration because only Customer & Identity writes identity rows (R11). Expand
-- only: reference rows, no table, no function, no index. Only SQL valid on PostgreSQL 16 and 18.
--
-- 1. identity.permissions: `risk.complaint.open`, `risk.complaint.advance` and
--    `risk.complaint.read`, bound to no resource type (the open makes a new complaint; the steps and
--    reads name a complaint or a work order, and only staff hold the keys). No key carries the R18
--    recovery mark.
-- 2. identity.role_permissions: platform_admin holds all three (R12). No technician, homeowner,
--    household-role, partner-role or other staff-role link: homeowners and technicians do not open
--    complaints under the placeholder (OD-W6-15 option B is a later client row). ON CONFLICT DO
--    NOTHING keeps a replay harmless, as in 0035.
INSERT INTO identity.permissions (key, resource_type, recovery_allowed)
VALUES
  ('risk.complaint.open', NULL, false),
  ('risk.complaint.advance', NULL, false),
  ('risk.complaint.read', NULL, false)
ON CONFLICT (key) DO NOTHING;

INSERT INTO identity.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM identity.roles r
CROSS JOIN identity.permissions p
WHERE r.key = 'platform_admin'
  AND p.key IN (
    'risk.complaint.open',
    'risk.complaint.advance',
    'risk.complaint.read'
  )
ON CONFLICT (role_id, permission_id) DO NOTHING;
