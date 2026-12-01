-- 0114_identity-ops-agent-manual-action-permissions.sql (founder round 34, G-OPS-002-5 option B)
-- owner: customer-identity
--
-- Grants `ops_agent` the three Operations manual-action permissions that migration 0105 gave to
-- `platform_admin` only while G-OPS-002-5 was open (fail closed). Founder round 34
-- (docs/01-business/founder-decisions/founder-round-34.md item 3) chose option B: `ops_agent`
-- holds propose, authorize and execute. Executing still needs the kind's owning permission and a
-- recent sign-in, and the second-person rules of OD-W8-04 are unchanged (the routes enforce both).
-- Landed as a Customer & Identity migration because only Customer & Identity writes identity rows
-- (ADR-0012 R11). The file number is provisional: it is renumbered to the next free number on
-- `main` before merge (a file rename and this header line only; no other statement names the
-- number). Expand only: reference rows, no table, no function, no index. Only SQL valid on
-- PostgreSQL 16 and 18. ON CONFLICT DO NOTHING keeps a replay harmless.
INSERT INTO identity.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM identity.roles r
CROSS JOIN identity.permissions p
WHERE r.key = 'ops_agent'
  AND p.key IN (
    'ops-manual-action.propose',
    'ops-manual-action.authorize',
    'ops-manual-action.execute'
  )
ON CONFLICT (role_id, permission_id) DO NOTHING;
