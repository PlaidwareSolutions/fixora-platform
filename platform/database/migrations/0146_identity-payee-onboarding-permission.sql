-- 0146_identity-payee-onboarding-permission.sql (FIX-COM-002 Part 11)
-- owner: customer-identity
--
-- The permission of the route Commerce declares for starting a contractor company's onboarding at
-- the payment provider (FIX-COM-002 plan P11-D5; G-COM-002-7; owner decision 2026-12-02; ADR-0012
-- R11, R12, R15, R16, R17, R20), landed as a Customer & Identity migration because only Customer &
-- Identity writes identity rows (R11). Expand only: reference rows. Only SQL valid on PostgreSQL 16
-- and 18.
--
-- 1. identity.permissions: one platform key for staff. It does not carry the R18 recovery mark.
-- 2. identity.role_permissions: platform_admin holds it, as it holds the other staff money keys;
--    no household, technician or contractor role holds it (no contractor screen is decided).
--    ON CONFLICT DO NOTHING keeps a replay harmless.
INSERT INTO identity.permissions (key, resource_type, recovery_allowed)
VALUES ('payee.onboard', NULL, false)
ON CONFLICT (key) DO NOTHING;

INSERT INTO identity.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM identity.roles r
CROSS JOIN identity.permissions p
WHERE r.key = 'platform_admin'
  AND p.key = 'payee.onboard'
ON CONFLICT (role_id, permission_id) DO NOTHING;
