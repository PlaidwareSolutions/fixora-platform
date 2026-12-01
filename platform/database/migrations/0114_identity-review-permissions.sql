-- 0114_identity-review-permissions.sql (FIX-HO-014 Part 4)
-- owner: customer-identity
--
-- The permissions of the two private feedback routes Engagement declares (FIX-HO-014 plan section
-- 12, P4-6; ADR-0012 R11, R12, R16, R17, R20), landed as a Customer & Identity migration because
-- only Customer & Identity writes identity rows (R11). Expand only: reference rows. Only SQL valid
-- on PostgreSQL 16 and 18.
--
-- 1. identity.permissions: two keys with no resource type; each route checks its key on the
--    caller's own user resource (the notification.read precedent of 0063), and the command then
--    narrows to the one person the feedback was asked of. No key carries the R18 recovery mark.
-- 2. identity.role_permissions: the homeowner role holds both. No household-role link: feedback
--    is asked of one person, not a household. ON CONFLICT DO NOTHING keeps a replay harmless.
INSERT INTO identity.permissions (key, resource_type, recovery_allowed)
VALUES
  ('review.read', NULL, false),
  ('review.submit', NULL, false)
ON CONFLICT (key) DO NOTHING;

INSERT INTO identity.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM identity.roles r
CROSS JOIN identity.permissions p
WHERE r.key = 'homeowner'
  AND p.key IN ('review.read', 'review.submit')
ON CONFLICT (role_id, permission_id) DO NOTHING;
