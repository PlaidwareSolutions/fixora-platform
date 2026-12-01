-- 0110_identity-feature-flag-permissions.sql (FIX-PLAT-010)
-- owner: customer-identity
--
-- The three permissions of the feature flag routes (plan docs/implementation/FIX-PLAT-010-plan.md
-- D-10; founder round 27, OD-W9-18 option A as adopted: platform_admin only, the operations-agent
-- role holds no flag permission, and OD-W9-06 as corrected; ADR-0012 R11, R12, R16, R17), landed as
-- a Customer & Identity migration because only Customer & Identity writes identity rows (R11), as
-- FIX-PLAT-009 did with its permissions. The file number is provisional: the lead renumbers it at
-- merge (a file rename and this header line only). Expand only: reference rows, no table, no
-- function, no index. Only SQL valid on PostgreSQL 16 and 18.
--
-- 1. identity.permissions: `feature-flag.read` (GET /api/v1/manage/feature-flags),
--    `feature-flag.propose` (POST /api/v1/manage/feature-flags/{flagKey}/rollouts) and
--    `feature-flag.decide` (approve or decline a proposed rollout), bound to no resource type (staff
--    hold them platform-wide, as the other staff keys). None carries an R18 recovery mark.
-- 2. identity.role_permissions: platform_admin holds all three (R12). No other role: `ops_agent`
--    holds none (OD-W9-18 A, OD-W9-06), nor does any customer, partner or household role.
--    ON CONFLICT DO NOTHING keeps a replay harmless.
INSERT INTO identity.permissions (key, resource_type, recovery_allowed)
VALUES
  ('feature-flag.read', NULL, false),
  ('feature-flag.propose', NULL, false),
  ('feature-flag.decide', NULL, false)
ON CONFLICT (key) DO NOTHING;

INSERT INTO identity.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM identity.roles r
CROSS JOIN identity.permissions p
WHERE r.key = 'platform_admin'
  AND p.key IN ('feature-flag.read', 'feature-flag.propose', 'feature-flag.decide')
ON CONFLICT (role_id, permission_id) DO NOTHING;
