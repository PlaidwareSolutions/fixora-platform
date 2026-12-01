-- 0128_identity-intelligence-permissions.sql (FIX-INT-002)
-- owner: customer-identity
--
-- The four permissions of the Intelligence staff routes (plan docs/implementation/FIX-INT-002-plan.md
-- D-10; founder round 27, OD-W9-06 shape as corrected: platform_admin only, the operations-agent
-- role holds no campaign, flag, AI or analytics permission; ADR-0012 R11, R12, R16, R17), landed as
-- a Customer & Identity migration because only Customer & Identity writes identity rows (R11), as
-- FIX-PLAT-010 did with its permissions. The file number is provisional: the next after the
-- intelligence foundation on this branch; the lead renumbers it at merge (a file rename and this
-- header line only). Expand only: reference rows, no table, no function, no index. Only SQL valid
-- on PostgreSQL 16 and 18.
--
-- 1. identity.permissions, bound to no resource type (staff hold them platform-wide, as the other
--    staff keys), none with an R18 recovery mark:
--    `analytics.read` (GetMetric, GetDashboardProjection, GetGeoDensity: every count withheld below
--    the minimum group size, OD-W9-15), `analytics-evaluation.read` (GetModelEvaluation, a
--    person-linked record, OD-W9-14), `analytics-metric.define` (DefineMetric) and
--    `analytics-projection.rebuild` (RebuildProjection).
-- 2. identity.role_permissions: platform_admin holds all four (R12). No other role: `ops_agent`
--    holds none (OD-W9-06), nor does any customer, partner or household role.
--    ON CONFLICT DO NOTHING keeps a replay harmless.
INSERT INTO identity.permissions (key, resource_type, recovery_allowed)
VALUES
  ('analytics.read', NULL, false),
  ('analytics-evaluation.read', NULL, false),
  ('analytics-metric.define', NULL, false),
  ('analytics-projection.rebuild', NULL, false)
ON CONFLICT (key) DO NOTHING;

INSERT INTO identity.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM identity.roles r
CROSS JOIN identity.permissions p
WHERE r.key = 'platform_admin'
  AND p.key IN (
    'analytics.read',
    'analytics-evaluation.read',
    'analytics-metric.define',
    'analytics-projection.rebuild'
  )
ON CONFLICT (role_id, permission_id) DO NOTHING;
