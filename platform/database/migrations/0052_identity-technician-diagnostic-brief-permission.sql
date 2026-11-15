-- 0052_identity-technician-diagnostic-brief-permission.sql (FIX-TECH-006 Part A; number provisional, renumbered at merge)
-- owner: customer-identity
--
-- The permission Marketplace Fulfillment declares for the technician diagnostic brief route
-- (FIX-TECH-006 plan section 1.2, ruling D3), landed as a Customer & Identity migration because only
-- Customer & Identity writes identity rows (ADR-0012 R11). Expand only: reference rows. Only SQL valid
-- on PostgreSQL 16 and 18.
--
-- 1. identity.permissions: one key bound to an organization (the technician's contractor, ADR-0012 R9).
--    It carries no R18 recovery mark. A separate key (not technician.appointment.read) because the
--    brief shows AI output and homeowner-derived data, a wider read than an appointment window, and
--    Operations can withdraw it on its own.
-- 2. identity.role_permissions: the `technician` role holds it. No staff role and no household role
--    does: a staff member never acts as a technician.
INSERT INTO identity.permissions (key, resource_type, recovery_allowed)
VALUES ('technician.diagnostic-brief.read', 'organization', false)
ON CONFLICT (key) DO NOTHING;

INSERT INTO identity.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM identity.roles r
CROSS JOIN identity.permissions p
WHERE r.key = 'technician' AND p.key = 'technician.diagnostic-brief.read'
ON CONFLICT (role_id, permission_id) DO NOTHING;
