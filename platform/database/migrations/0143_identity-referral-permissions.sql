-- 0143_identity-referral-permissions.sql (FIX-ENG-008 Part A)
-- owner: customer-identity
--
-- The permissions of the referral routes Engagement declares (FIX-ENG-008 plan D-9; ADR-0012 R11,
-- R12, R16, R17, R20), landed as a Customer & Identity migration because only Customer & Identity
-- writes identity rows (R11). Expand only: reference rows. Only SQL valid on PostgreSQL 16 and 18.
--
-- 1. identity.permissions: two keys with no resource type; each route checks its key on the
--    caller's own user resource (the notification.read precedent of 0063), and the command then
--    reads or changes only the caller's own referral. No key carries the R18 recovery mark.
-- 2. identity.role_permissions: the homeowner role holds both. No staff role holds either: a staff
--    view of referrals is not decided (G-ENG-008-4). ON CONFLICT DO NOTHING keeps a replay harmless.
INSERT INTO identity.permissions (key, resource_type, recovery_allowed)
VALUES
  ('referral.create', NULL, false),
  ('referral.read', NULL, false)
ON CONFLICT (key) DO NOTHING;

INSERT INTO identity.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM identity.roles r
CROSS JOIN identity.permissions p
WHERE r.key = 'homeowner'
  AND p.key IN ('referral.create', 'referral.read')
ON CONFLICT (role_id, permission_id) DO NOTHING;
