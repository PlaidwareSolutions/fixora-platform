-- 0105_identity-operations-manual-action-permissions.sql (FIX-OPS-002 Part 2)
-- owner: customer-identity
--
-- The three permissions of the Operations manual-action routes (plan
-- docs/implementation/FIX-OPS-002-plan.md D-25; OD-W8-17 A, OD-W8-24 A; ADR-0012 R11, R12, R16,
-- R17), landed as a Customer & Identity migration because only Customer & Identity writes identity
-- rows (R11). The file number is provisional: it is renumbered to the next free number on `main`
-- before merge (a file rename and this header line only; no other statement names the number).
-- Expand only: reference rows, no table, no function, no index. Only SQL valid on PostgreSQL 16 and
-- 18.
--
-- 1. identity.permissions: `ops-manual-action.propose`, `ops-manual-action.authorize`,
--    `ops-manual-action.execute`, bound to no resource type (staff hold them platform-wide, as the
--    other staff keys). None carries an R18 recovery mark.
-- 2. identity.role_permissions: platform_admin holds all three (R12). No other role: whether
--    `ops_agent` holds them is G-OPS-002-5 (fail closed until decided); no customer, partner or
--    household role holds any. Holding one never grants the owning domain's key: the execute route
--    also authorises the kind's own permission. ON CONFLICT DO NOTHING keeps a replay harmless.
INSERT INTO identity.permissions (key, resource_type, recovery_allowed)
VALUES
  ('ops-manual-action.propose', NULL, false),
  ('ops-manual-action.authorize', NULL, false),
  ('ops-manual-action.execute', NULL, false)
ON CONFLICT (key) DO NOTHING;

INSERT INTO identity.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM identity.roles r
CROSS JOIN identity.permissions p
WHERE r.key = 'platform_admin'
  AND p.key IN (
    'ops-manual-action.propose',
    'ops-manual-action.authorize',
    'ops-manual-action.execute'
  )
ON CONFLICT (role_id, permission_id) DO NOTHING;
