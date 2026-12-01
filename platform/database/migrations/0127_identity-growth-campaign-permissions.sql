-- 0126_identity-growth-campaign-permissions.sql (FIX-GROW-002)
-- owner: customer-identity
--
-- The four permissions of the Growth campaign routes (plan docs/implementation/FIX-GROW-002-plan.md
-- D-9; founder round 27: OD-W9-06 as adopted and corrected, `platform_admin` only holds
-- `campaign.draft`, `campaign.approve` and `campaign.run`, and the operations-agent role holds no
-- campaign permission; ADR-0012 R11, R12, R16, R17), landed as a Customer & Identity migration
-- because only Customer & Identity writes identity rows (R11), as FIX-PLAT-010 did with its keys.
-- The file number is provisional: the lead renumbers it at merge (a file rename and this header
-- line only). Expand only: reference rows, no table, no function, no index. Only SQL valid on
-- PostgreSQL 16 and 18.
--
-- 1. identity.permissions: the three keys OD-W9-06 names and `campaign.read` (the staff reads of
--    campaigns, runs, recipients, segments, attributions and lifecycle states; plan D-9), bound to
--    no resource type (staff hold them platform-wide, as the other staff keys). None carries an R18
--    recovery mark.
-- 2. identity.role_permissions: platform_admin holds all four (R12). No other role: `ops_agent`
--    holds none (OD-W9-06), nor does any customer, partner or household role. ON CONFLICT DO
--    NOTHING keeps a replay harmless.
INSERT INTO identity.permissions (key, resource_type, recovery_allowed)
VALUES
  ('campaign.read', NULL, false),
  ('campaign.draft', NULL, false),
  ('campaign.approve', NULL, false),
  ('campaign.run', NULL, false)
ON CONFLICT (key) DO NOTHING;

INSERT INTO identity.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM identity.roles r
CROSS JOIN identity.permissions p
WHERE r.key = 'platform_admin'
  AND p.key IN ('campaign.read', 'campaign.draft', 'campaign.approve', 'campaign.run')
ON CONFLICT (role_id, permission_id) DO NOTHING;
