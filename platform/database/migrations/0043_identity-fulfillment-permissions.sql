-- 0043_identity-fulfillment-permissions.sql (FIX-FUL-002 Part A)
-- owner: customer-identity
--
-- The permissions Marketplace Fulfillment declares for the Part A routes (FIX-FUL-002 plan section
-- 10; ADR-0012 R11, R12, R16, R17, R20), landed as a Customer & Identity migration because only
-- Customer & Identity writes identity rows (R11). Expand only: reference rows. Only SQL valid on
-- PostgreSQL 16 and 18. No extension is used.
--
-- 1. identity.permissions: the three homeowner keys are bound to a property (a request belongs to the
--    property it is about); the three dispatch keys have no resource type (platform staff). No key
--    carries the R18 recovery mark.
-- 2. identity.role_permissions: platform_admin holds the three dispatch keys (the audited script of
--    OD-W4-01 runs as a named staff user; a dispatcher role belongs to the Operations domain).
-- 3. identity.household_role_permissions: the household owner holds create, read and cancel on their
--    household's properties; a member reads. Cancelling is also limited to the requester by the
--    command itself. ON CONFLICT DO NOTHING keeps a replay harmless.
INSERT INTO identity.permissions (key, resource_type, recovery_allowed)
VALUES
  ('service-request.create', 'property', false),
  ('service-request.read', 'property', false),
  ('service-request.cancel', 'property', false),
  ('dispatch.match', NULL, false),
  ('dispatch.escalate', NULL, false),
  ('dispatch.exception.read', NULL, false)
ON CONFLICT (key) DO NOTHING;

INSERT INTO identity.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM identity.roles r
CROSS JOIN identity.permissions p
WHERE r.key = 'platform_admin'
  AND p.key IN ('dispatch.match', 'dispatch.escalate', 'dispatch.exception.read')
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO identity.household_role_permissions (household_role, permission_id)
SELECT hr.key, p.id
FROM identity.household_roles hr
CROSS JOIN identity.permissions p
WHERE (hr.key = 'owner'
    AND p.key IN ('service-request.create', 'service-request.read', 'service-request.cancel'))
  OR (hr.key = 'member' AND p.key = 'service-request.read')
ON CONFLICT (household_role, permission_id) DO NOTHING;
