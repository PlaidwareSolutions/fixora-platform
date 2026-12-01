-- 0106_identity-fraud-signal-permission.sql (FIX-RISK-011)
-- owner: customer-identity
--
-- The permission Trust & Risk declares for the staff read of fraud signals (FIX-RISK-011 decision
-- D-9; ADR-0012 R11, R12, R16, R17), landed as a Customer & Identity migration because only Customer
-- & Identity writes identity rows (R11). The file number is provisional: the lead renumbers it at
-- merge (a file rename and this header line only; no other statement names the number). Expand only:
-- reference rows, no table, no function, no index. Only SQL valid on PostgreSQL 16 and 18.
--
-- 1. identity.permissions: `risk.fraud-signal.read`, bound to no resource type (the read names a work
--    order, a plain reference, not a Trust & Risk resource). It carries no R18 recovery mark.
-- 2. identity.role_permissions: platform_admin holds it (R12). No other role: ops_agent, customer,
--    partner and household roles hold none (Trust & Risk section 18: fraud information is
--    least-privilege). ON CONFLICT DO NOTHING keeps a replay harmless.
INSERT INTO identity.permissions (key, resource_type, recovery_allowed)
VALUES ('risk.fraud-signal.read', NULL, false)
ON CONFLICT (key) DO NOTHING;

INSERT INTO identity.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM identity.roles r
CROSS JOIN identity.permissions p
WHERE r.key = 'platform_admin'
  AND p.key = 'risk.fraud-signal.read'
ON CONFLICT (role_id, permission_id) DO NOTHING;
