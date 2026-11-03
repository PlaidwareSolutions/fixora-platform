-- 0018_identity-home-geography-permissions.sql (FIX-HOME-006)
-- owner: customer-identity
--
-- The permissions Home Intelligence declares for its geography and waitlist routes (FIX-HOME-006
-- decisions D4 and D13; the plan's section 1.2.2; ADR-0012 R11, R12, R16, R17), landed as a Customer
-- & Identity migration because only Customer & Identity writes identity rows (R11; OD-ID-001-03).
-- Expand only: reference rows, no table, no function, no index. Only SQL valid on PostgreSQL 16 and
-- 18.
--
-- 1. One identity.permissions row per key, each with no resource type (R17: homeowner, a customer
--    role, holds only such keys; Wave 1 resolves platform scope only, R9). No key carries the R18
--    recovery mark.
-- 2. identity.role_permissions: homeowner holds the serviceability check and its own waitlist
--    entries (the requirement's Authorization table; the handlers limit each to the actor's own
--    entries); platform_admin holds all seven (R12). A market assignment holds nothing (R9).
--    ON CONFLICT DO NOTHING keeps a replay harmless, as in 0007, 0015 and 0016.
INSERT INTO identity.permissions (key, resource_type, recovery_allowed)
VALUES
  ('serviceability.check', NULL, false),
  ('waitlist.join', NULL, false),
  ('waitlist.leave', NULL, false),
  ('waitlist.read', NULL, false),
  ('geography.read', NULL, false),
  ('geography.manage', NULL, false),
  ('waitlist.read-demand', NULL, false)
ON CONFLICT (key) DO NOTHING;

INSERT INTO identity.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM identity.roles r
CROSS JOIN identity.permissions p
WHERE r.key = 'homeowner'
  AND p.key IN ('serviceability.check', 'waitlist.join', 'waitlist.leave', 'waitlist.read')
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO identity.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM identity.roles r
CROSS JOIN identity.permissions p
WHERE r.key = 'platform_admin'
  AND p.key IN (
    'serviceability.check',
    'waitlist.join',
    'waitlist.leave',
    'waitlist.read',
    'geography.read',
    'geography.manage',
    'waitlist.read-demand'
  )
ON CONFLICT (role_id, permission_id) DO NOTHING;
