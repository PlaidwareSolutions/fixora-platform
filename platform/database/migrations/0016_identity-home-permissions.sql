-- 0016_identity-home-permissions.sql (FIX-HOME-002)
-- owner: customer-identity
--
-- The permissions Home Intelligence declares for its Wave 1 routes (FIX-HOME-002 decisions D2 and
-- D3; ADR-0012 R11, R16, R17), landed as a Customer & Identity migration because only Customer &
-- Identity writes identity rows (R11; OD-ID-001-03). Expand only: reference rows, no table, no
-- function, no index. Only SQL valid on PostgreSQL 16 and 18.
--
-- 1. One identity.permissions row per key with its resource type (none, household or property);
--    no key carries the R18 recovery mark.
-- 2. One identity.role_permissions row linking platform_admin to each key (requirement step 3;
--    R17 (b): a staff role whose platform scope contains the resource). No other role is linked:
--    homeowner's link to property.list is FIX-ID-005's with the other self-service keys, and the
--    household-role grants for owner and member (the plan's section 1.2.2) wait for the storage
--    FIX-ID-005's Authorizer defines (input I-1). ON CONFLICT DO NOTHING keeps a replay harmless,
--    as in 0007 and 0015.
INSERT INTO identity.permissions (key, resource_type, recovery_allowed)
VALUES
  ('property.list', NULL, false),
  ('property.create', 'household', false),
  ('property.read', 'property', false),
  ('property.update', 'property', false),
  ('property.activate', 'property', false),
  ('property.archive', 'property', false),
  ('equipment.write', 'property', false),
  ('fact.dispute', 'property', false)
ON CONFLICT (key) DO NOTHING;

INSERT INTO identity.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM identity.roles r
CROSS JOIN identity.permissions p
WHERE r.key = 'platform_admin'
  AND p.key IN (
    'property.list',
    'property.create',
    'property.read',
    'property.update',
    'property.activate',
    'property.archive',
    'equipment.write',
    'fact.dispute'
  )
ON CONFLICT (role_id, permission_id) DO NOTHING;
