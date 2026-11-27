-- 0068_identity-contractor-job-report-permission.sql (FIX-CON-009)
-- owner: customer-identity
--
-- The permission Marketplace Supply declares for the contractor company's own job report (FIX-CON-009
-- plan D-5; lead ruling on B-1 of 2026-11-27; OD-W5-15 option A; ADR-0012 R11, R16, R17), landed as
-- a Customer & Identity migration because only Customer & Identity writes identity rows (R11), on the
-- precedent of 0039. Expand only: reference rows. Only SQL valid on PostgreSQL 16 and 18.
--
-- 1. identity.permissions: `contractor.job-report.read`, bound to the `organization` resource type
--    (the route resolves the organization from the path, never from a body). No R18 recovery mark.
-- 2. identity.role_permissions: only `contractor_admin` holds it. Staff (`platform_admin`) do not: a
--    staff grant, if wanted, comes with the Wave 8 Operations work and is not decided here. The
--    technician holds it not, and no household role does. ON CONFLICT DO NOTHING keeps a replay
--    harmless.
INSERT INTO identity.permissions (key, resource_type, recovery_allowed)
VALUES ('contractor.job-report.read', 'organization', false)
ON CONFLICT (key) DO NOTHING;

INSERT INTO identity.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM identity.roles r
CROSS JOIN identity.permissions p
WHERE r.key = 'contractor_admin' AND p.key = 'contractor.job-report.read'
ON CONFLICT (role_id, permission_id) DO NOTHING;
