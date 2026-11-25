-- 00XX_identity-engagement-permissions.sql (FIX-ENG-002)
-- owner: customer-identity
--
-- The permissions Engagement declares for its routes (FIX-ENG-002 plan section 6; ADR-0012 R11,
-- R12, R16, R17, R20), landed as a Customer & Identity migration because only Customer & Identity
-- writes identity rows (R11). Expand only: reference rows. Only SQL valid on PostgreSQL 16 and 18.
--
-- 1. identity.permissions: two recipient keys with no resource type (each route checks them on the
--    caller's own user resource, as the identity self-service keys of 0015 are) and three platform
--    keys for staff (the template versions, the suppressions and the delivery status of a notice).
--    No key carries the R18 recovery mark.
-- 2. identity.role_permissions: the homeowner role holds the two recipient keys (Wave 7 notices are
--    homeowner notices; technician notices are deferred, OD-W7-18 option A); platform_admin holds
--    the three staff keys. No household-role link: a notice belongs to one person, not a household.
--    ON CONFLICT DO NOTHING keeps a replay harmless.
INSERT INTO identity.permissions (key, resource_type, recovery_allowed)
VALUES
  ('notification.read', NULL, false),
  ('notification.mark-read', NULL, false),
  ('message-template.version.create', NULL, false),
  ('suppression.create', NULL, false),
  ('notification.delivery-status.read', NULL, false)
ON CONFLICT (key) DO NOTHING;

INSERT INTO identity.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM identity.roles r
CROSS JOIN identity.permissions p
WHERE (r.key = 'homeowner'
    AND p.key IN (
      'notification.read',
      'notification.mark-read'
    ))
  OR (r.key = 'platform_admin'
    AND p.key IN (
      'message-template.version.create',
      'suppression.create',
      'notification.delivery-status.read'
    ))
ON CONFLICT (role_id, permission_id) DO NOTHING;
