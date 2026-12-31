-- 0201_identity-delivery-drill-permission.sql (FIX-VS-010, plan section 12)
-- owner: customer-identity
--
-- The permission Engagement declares for the delivery failure drill of a test environment
-- (`FailNotificationForDrill`; ADR-0012 R11, R16, R17, amendment 2026-12-31, accepted under the part-owner's
-- standing instruction of 2026-12-31, recommended option taken), landed as a Customer & Identity migration because only Customer & Identity writes identity rows (R11). Expand only: reference rows, no
-- table, no function, no index. Only SQL valid on PostgreSQL 16 and 18.
--
-- 1. identity.permissions: 1 key, notification.delivery-drill, with no resource type. No R18 recovery mark.
-- 2. identity.role_permissions: `platform_admin` holds it and no other role. ON CONFLICT DO NOTHING keeps a replay
--    harmless.
--
-- Every database gets these two rows, Production as well. The key does nothing there: the API does not start in
-- Production with the setting of the drill, and the command refuses every environment but Development and Staging.
INSERT INTO identity.permissions (key, resource_type, recovery_allowed)
VALUES
  ('notification.delivery-drill', NULL, false)
ON CONFLICT (key) DO NOTHING;

INSERT INTO identity.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM identity.roles r
CROSS JOIN identity.permissions p
WHERE r.key = 'platform_admin'
  AND p.key = 'notification.delivery-drill'
ON CONFLICT (role_id, permission_id) DO NOTHING;
