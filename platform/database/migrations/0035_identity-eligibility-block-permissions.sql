-- 0035_identity-eligibility-block-permissions.sql (FIX-RISK-010)
-- owner: customer-identity
--
-- The permissions Trust & Risk declares for eligibility blocks (FIX-RISK-010 decision D-6; ADR-0012
-- R11, R12, R16, R17), landed as a Customer & Identity migration because only Customer & Identity
-- writes identity rows (R11). Expand only: reference rows, no table, no function, no index. Only SQL
-- valid on PostgreSQL 16 and 18.
--
-- 1. identity.permissions: `risk.eligibility-block.create` and `risk.eligibility-block.read`, bound
--    to no resource type (the create makes a new block, the read names a subject, not a resource),
--    and `risk.eligibility-block.clear`, bound to the `eligibility_block` resource type (R17: the
--    caller names the block it clears). No key carries the R18 recovery mark.
-- 2. identity.role_permissions: platform_admin holds all three (R12). No homeowner, household-role,
--    partner-role or other staff-role link. ON CONFLICT DO NOTHING keeps a replay harmless, as in
--    0020, 0024 and 0027.
INSERT INTO identity.permissions (key, resource_type, recovery_allowed)
VALUES
  ('risk.eligibility-block.create', NULL, false),
  ('risk.eligibility-block.clear', 'eligibility_block', false),
  ('risk.eligibility-block.read', NULL, false)
ON CONFLICT (key) DO NOTHING;

INSERT INTO identity.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM identity.roles r
CROSS JOIN identity.permissions p
WHERE r.key = 'platform_admin'
  AND p.key IN (
    'risk.eligibility-block.create',
    'risk.eligibility-block.clear',
    'risk.eligibility-block.read'
  )
ON CONFLICT (role_id, permission_id) DO NOTHING;
