-- 0176_identity-business-setting-permissions.sql (FIX-MGMT-008 Part 2, G-MGMT-008-1)
-- owner: customer-identity
--
-- The three permissions of the business setting routes (plan
-- docs/implementation/FIX-MGMT-008-part-2-plan.md; ADR-0012 R11, R12, R16, R17), a Customer & Identity
-- migration because only Customer & Identity writes identity rows (R11). The file number is
-- provisional: it is renumbered at merge (a file rename and this header line only). Expand only:
-- reference rows.
--
-- `business-setting.read` (the staff list), `business-setting.draft` (write a draft and send it for
-- approval) and `business-setting.decide` (approve, activate or decline), bound to no resource type
-- and with no R18 recovery mark. platform_admin holds all three; no other role holds any.
INSERT INTO identity.permissions (key, resource_type, recovery_allowed)
VALUES
  ('business-setting.read', NULL, false),
  ('business-setting.draft', NULL, false),
  ('business-setting.decide', NULL, false)
ON CONFLICT (key) DO NOTHING;

INSERT INTO identity.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM identity.roles r
CROSS JOIN identity.permissions p
WHERE r.key = 'platform_admin'
  AND p.key IN ('business-setting.read', 'business-setting.draft', 'business-setting.decide')
ON CONFLICT (role_id, permission_id) DO NOTHING;
