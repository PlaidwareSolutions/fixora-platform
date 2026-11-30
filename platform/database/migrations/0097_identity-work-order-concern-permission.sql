-- 0097_identity-work-order-concern-permission.sql (FIX-HO-014 Part 3; G-HO-014-1 option A)
-- owner: customer-identity
--
-- The permission Service Execution declares for the homeowner's "report a problem" after completed
-- work (OD-W7-07 option A, OD-W5-05 option A; plan docs/implementation/FIX-HO-014-plan.md section
-- 10; ADR-0012 R11, R16, R17, R20), landed as a Customer & Identity migration because only Customer
-- & Identity writes identity rows (R11). Its own migration, apart from 0096 (lead ruling 2026-11-29,
-- plan H-7). The file number is provisional: the lead renumbers it at merge (a file rename and this
-- header line only; no other statement names the number). Expand only: reference rows, no table, no
-- function, no index. Only SQL valid on PostgreSQL 16 and 18.
--
-- 1. identity.permissions: `work-order.concern.record`, bound to a property (a work order belongs to
--    the property its service request is about, as `work-order.signoff` of 0096). No R18 recovery
--    mark.
-- 2. identity.household_role_permissions: the household owner role only; the command narrows it to
--    the request's creator (OD-W5-05), so a member, a co-owner who did not book and a later owner
--    are refused. No staff, technician, partner or other role link: staff read the statements
--    through `work-order.staff-read` (0056) and record nothing with this key.
-- ON CONFLICT DO NOTHING keeps a replay harmless.
INSERT INTO identity.permissions (key, resource_type, recovery_allowed)
VALUES
  ('work-order.concern.record', 'property', false)
ON CONFLICT (key) DO NOTHING;

INSERT INTO identity.household_role_permissions (household_role, permission_id)
SELECT hr.key, p.id
FROM identity.household_roles hr
CROSS JOIN identity.permissions p
WHERE hr.key = 'owner'
  AND p.key = 'work-order.concern.record'
ON CONFLICT (household_role, permission_id) DO NOTHING;
