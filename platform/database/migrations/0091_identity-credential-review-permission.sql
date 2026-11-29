-- 0091_identity-credential-review-permission.sql (FIX-SUP-007; reserved as 0105, a batch placeholder of 2026-11-29 the lead may shift at merge)
-- owner: customer-identity
--
-- The permission Marketplace Supply declares for the reviewer's reads (FIX-SUP-007 plan decision
-- D-1; ADR-0012 R11, R16, R17), landed as a Customer & Identity migration because only Customer &
-- Identity writes identity rows (R11). Expand only: reference rows, no table, no function, no index.
-- Only SQL valid on PostgreSQL 16 and 18.
--
-- 1. identity.permissions: 1 key, credential.review.read, bound to no resource (a staff key mounted
--    under /manage): the technician activation review queue and a credential's evidence through
--    short-lived signed links, every evidence read audited. No R18 recovery mark.
-- 2. identity.role_permissions: platform_admin holds it. ops_agent is not seeded yet (OD-W8-03 B:
--    "until FIX-ID-009 seeds ops_agent ... every new Operations permission is held by platform_admin
--    only"); FIX-ID-009 grants it to ops_agent (plan hand-off H-1). No partner role holds it.
--    ON CONFLICT DO NOTHING keeps a replay harmless.
INSERT INTO identity.permissions (key, resource_type, recovery_allowed)
VALUES
  ('credential.review.read', NULL, false)
ON CONFLICT (key) DO NOTHING;

INSERT INTO identity.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM identity.roles r
CROSS JOIN identity.permissions p
WHERE r.key = 'platform_admin'
  AND p.key = 'credential.review.read'
ON CONFLICT (role_id, permission_id) DO NOTHING;
