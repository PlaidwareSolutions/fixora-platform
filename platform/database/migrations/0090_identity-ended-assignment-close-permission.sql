-- 0090_identity-ended-assignment-close-permission.sql (OD-SVC-003-02)
-- owner: customer-identity
--
-- The permission Service Execution declares for the staff close of a work order stranded after its
-- assignment ended during the visit (founder round 21, OD-SVC-003-02; plan
-- docs/implementation/OD-SVC-003-02-staff-close-plan.md D-10; ADR-0012 R11, R12, R16, R17), landed
-- as a Customer & Identity migration because only Customer & Identity writes identity rows (R11).
-- Expand only: reference rows, no table, no function, no index. Only SQL valid on PostgreSQL 16 and
-- 18.
--
-- 1. identity.permissions: `work-order.ended-assignment.close`, bound to no resource type (staff
--    hold it platform-wide, as the other staff keys of 0056). It carries no R18 recovery mark.
-- 2. identity.role_permissions: platform_admin holds it (R12). No technician, homeowner,
--    household-role, partner-role or other staff-role link. The staff list of such work orders uses
--    the existing `work-order.staff-read` (0056). ON CONFLICT DO NOTHING keeps a replay harmless, as
--    in 0035.
INSERT INTO identity.permissions (key, resource_type, recovery_allowed)
VALUES
  ('work-order.ended-assignment.close', NULL, false)
ON CONFLICT (key) DO NOTHING;

INSERT INTO identity.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM identity.roles r
CROSS JOIN identity.permissions p
WHERE r.key = 'platform_admin'
  AND p.key = 'work-order.ended-assignment.close'
ON CONFLICT (role_id, permission_id) DO NOTHING;
