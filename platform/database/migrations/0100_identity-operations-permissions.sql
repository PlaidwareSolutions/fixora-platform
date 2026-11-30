-- 0100_identity-operations-permissions.sql (FIX-OPS-002 Part 1)
-- owner: customer-identity
--
-- The eight permissions of the Operations case and queue routes (plan
-- docs/implementation/FIX-OPS-002-plan.md D-6; founder round 23, OD-W8-03 option B; ADR-0012 R11,
-- R12, R16, R17), landed as a Customer & Identity migration because only Customer & Identity writes
-- identity rows (R11). The file number is provisional: the lead renumbers it at merge (a file rename
-- and this header line only; no other statement names the number). Expand only: reference rows, no
-- table, no function, no index. Only SQL valid on PostgreSQL 16 and 18.
--
-- 1. identity.permissions: `ops-queue.read`, `ops-case.read`, `ops-case.create`, `ops-case.assign`,
--    `ops-case.escalate`, `ops-case.note.add`, `ops-case.resolve`, `ops-case.close`, bound to no
--    resource type (staff hold them platform-wide, as the other staff keys). None carries an R18
--    recovery mark.
-- 2. identity.role_permissions: platform_admin holds all eight (R12). No other role: `ops_agent`
--    holds them once FIX-ID-009 seeds it with the ADR-0012 amendment (OD-W8-03 B); no customer,
--    partner or household role holds any. ON CONFLICT DO NOTHING keeps a replay harmless.
INSERT INTO identity.permissions (key, resource_type, recovery_allowed)
VALUES
  ('ops-queue.read', NULL, false),
  ('ops-case.read', NULL, false),
  ('ops-case.create', NULL, false),
  ('ops-case.assign', NULL, false),
  ('ops-case.escalate', NULL, false),
  ('ops-case.note.add', NULL, false),
  ('ops-case.resolve', NULL, false),
  ('ops-case.close', NULL, false)
ON CONFLICT (key) DO NOTHING;

INSERT INTO identity.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM identity.roles r
CROSS JOIN identity.permissions p
WHERE r.key = 'platform_admin'
  AND p.key IN (
    'ops-queue.read',
    'ops-case.read',
    'ops-case.create',
    'ops-case.assign',
    'ops-case.escalate',
    'ops-case.note.add',
    'ops-case.resolve',
    'ops-case.close'
  )
ON CONFLICT (role_id, permission_id) DO NOTHING;
