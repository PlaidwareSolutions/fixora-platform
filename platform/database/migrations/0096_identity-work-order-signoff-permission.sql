-- 0096_identity-work-order-signoff-permission.sql (FIX-HO-014 Part 2; G-HO-014-2 option A)
-- owner: customer-identity
--
-- The permission Service Execution declares for the homeowner's own sign-off of completed work
-- (OD-W7-07 option A, OD-W5-05 option A; plan docs/implementation/FIX-HO-014-plan.md section 9;
-- ADR-0012 R11, R16, R17, R20), landed as a Customer & Identity migration because only Customer &
-- Identity writes identity rows (R11). Expand only: reference rows, no table, no function, no index.
-- Only SQL valid on PostgreSQL 16 and 18.
--
-- 1. identity.permissions: `work-order.signoff`, bound to a property (a work order belongs to the
--    property its service request is about, as `scope-change.decide` of 0056). No R18 recovery mark.
-- 2. identity.household_role_permissions: the household owner role only; the command narrows it to
--    the request's creator (OD-W5-05), so a member, a co-owner who did not book and a later owner
--    are refused. No staff, technician, partner or other role link: staff record a sign-off only
--    through the OD-W5-09 person path (`work-order.homeowner-instruction`, 0056).
-- The lead ruled that G-HO-014-1 (report a problem, FIX-HO-014 Part 3) shares this migration; that
-- key is added here only if Part 3 lands before this migration reaches main, otherwise in its own.
-- ON CONFLICT DO NOTHING keeps a replay harmless.
INSERT INTO identity.permissions (key, resource_type, recovery_allowed)
VALUES
  ('work-order.signoff', 'property', false)
ON CONFLICT (key) DO NOTHING;

INSERT INTO identity.household_role_permissions (household_role, permission_id)
SELECT hr.key, p.id
FROM identity.household_roles hr
CROSS JOIN identity.permissions p
WHERE hr.key = 'owner'
  AND p.key = 'work-order.signoff'
ON CONFLICT (household_role, permission_id) DO NOTHING;
