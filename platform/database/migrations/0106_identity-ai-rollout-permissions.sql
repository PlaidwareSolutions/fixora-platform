-- 0106_identity-ai-rollout-permissions.sql (FIX-DIAG-011)
-- owner: customer-identity
--
-- The four permissions of the AI version registration and rollout routes (plan
-- docs/implementation/FIX-DIAG-011-plan.md D-13; founder round 27, OD-W9-17 and OD-W9-06 A:
-- platform_admin only, the operations agent holds no AI permission; ADR-0012 R11, R12, R16, R17),
-- landed as a Customer & Identity migration because only Customer & Identity writes identity rows
-- (R11). The file number is provisional: the lead renumbers it at merge (a file rename and this
-- header line only; no other statement names the number). Expand only: reference rows, no table,
-- no function, no index. Only SQL valid on PostgreSQL 16 and 18.
--
-- 1. identity.permissions: `ai-version.register` (register a model, prompt or rule version),
--    `ai-rollout.read` (the versions and the rollout record), `ai-rollout.propose` (propose a
--    rollout or a rollback) and `ai-rollout.decide` (approve or decline one; never one's own
--    proposal, which the command and the table refuse). No resource type; none carries an R18
--    recovery mark.
-- 2. identity.role_permissions: platform_admin holds all four (R12). No other role: ops_agent holds
--    none (OD-W9-06 A, founder round 27); no customer, partner or household role holds any. ON
--    CONFLICT DO NOTHING keeps a replay harmless.
INSERT INTO identity.permissions (key, resource_type, recovery_allowed)
VALUES
  ('ai-version.register', NULL, false),
  ('ai-rollout.read', NULL, false),
  ('ai-rollout.propose', NULL, false),
  ('ai-rollout.decide', NULL, false)
ON CONFLICT (key) DO NOTHING;

INSERT INTO identity.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM identity.roles r
CROSS JOIN identity.permissions p
WHERE r.key = 'platform_admin'
  AND p.key IN ('ai-version.register', 'ai-rollout.read', 'ai-rollout.propose', 'ai-rollout.decide')
ON CONFLICT (role_id, permission_id) DO NOTHING;
