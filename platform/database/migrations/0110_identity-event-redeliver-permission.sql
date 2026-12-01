-- 0110_identity-event-redeliver-permission.sql (G-PLAT-EVT-REDELIVER-1)
-- owner: customer-identity
--
-- The permission of the operator's audited event re-delivery (plan
-- docs/implementation/G-PLAT-EVT-REDELIVER-1-plan.md D-1; ADR-0012 R11, R12, R16, R17), landed as a
-- Customer & Identity migration because only Customer & Identity writes identity rows (R11). The file
-- number is provisional: the lead renumbers it at merge (a file rename and this header line only; no
-- other statement names the number). Expand only: reference rows, no table, no function, no index.
-- Only SQL valid on PostgreSQL 16 and 18.
--
-- 1. identity.permissions: `event.redeliver` (POST /api/v1/manage/event-redeliveries), bound to no
--    resource type (an event id and a consumer name are platform references, not a domain
--    resource). It carries no R18 recovery mark. Reading the outcome uses `job-failure.read`
--    (FIX-PLAT-009), which already exists.
-- 2. identity.role_permissions: platform_admin holds it (R12). No other role: ops_agent, customer,
--    partner and household roles hold none. ON CONFLICT DO NOTHING keeps a replay harmless.
INSERT INTO identity.permissions (key, resource_type, recovery_allowed)
VALUES ('event.redeliver', NULL, false)
ON CONFLICT (key) DO NOTHING;

INSERT INTO identity.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM identity.roles r
CROSS JOIN identity.permissions p
WHERE r.key = 'platform_admin'
  AND p.key = 'event.redeliver'
ON CONFLICT (role_id, permission_id) DO NOTHING;
