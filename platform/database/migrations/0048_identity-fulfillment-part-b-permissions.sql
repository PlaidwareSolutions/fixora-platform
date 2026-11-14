-- 0047_identity-fulfillment-part-b-permissions.sql (FIX-FUL-002 Part B; number provisional, renumbered at merge)
-- owner: customer-identity
--
-- The permissions Marketplace Fulfillment declares for the Part B routes (FIX-FUL-002 plan section 10
-- and Appendix F item 2; ADR-0012 R11, R12, R16, R17, R20), landed as a Customer & Identity migration
-- because only Customer & Identity writes identity rows (R11). Expand only: reference rows. Only SQL
-- valid on PostgreSQL 16 and 18.
--
-- 1. identity.permissions: two homeowner keys bound to a property (an appointment belongs to the
--    property its request is about); eight technician keys bound to an organization (the technician's
--    contractor, ADR-0012 R9); one platform key for manual dispatch. No key carries the R18 recovery mark.
--    A key has one resource type, so the technician side of reschedule and cancel has keys of its own.
-- 2. identity.role_permissions: the `technician` role holds the eight technician keys; platform_admin
--    holds dispatch.assign (the audited script of OD-W4-01 and a dispatcher until the Operations
--    domain adds a role). Staff hold no technician key: a staff member never acts as a technician.
-- 3. identity.household_role_permissions: the household owner holds reschedule and cancel (the
--    command also limits both to the requester); a member holds neither. ON CONFLICT DO NOTHING keeps
--    a replay harmless.
INSERT INTO identity.permissions (key, resource_type, recovery_allowed)
VALUES
  ('appointment.reschedule', 'property', false),
  ('appointment.cancel', 'property', false),
  ('job-offer.read', 'organization', false),
  ('job-offer.respond', 'organization', false),
  ('technician.appointment.read', 'organization', false),
  ('technician.appointment.schedule', 'organization', false),
  ('technician.appointment.reschedule', 'organization', false),
  ('technician.appointment.cancel', 'organization', false),
  ('technician.appointment.progress', 'organization', false),
  ('technician.location.update', 'organization', false),
  ('dispatch.assign', NULL, false)
ON CONFLICT (key) DO NOTHING;

INSERT INTO identity.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM identity.roles r
CROSS JOIN identity.permissions p
WHERE (r.key = 'platform_admin' AND p.key = 'dispatch.assign')
  OR (r.key = 'technician'
    AND p.key IN (
      'job-offer.read',
      'job-offer.respond',
      'technician.appointment.read',
      'technician.appointment.schedule',
      'technician.appointment.reschedule',
      'technician.appointment.cancel',
      'technician.appointment.progress',
      'technician.location.update'
    ))
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO identity.household_role_permissions (household_role, permission_id)
SELECT hr.key, p.id
FROM identity.household_roles hr
CROSS JOIN identity.permissions p
WHERE hr.key = 'owner' AND p.key IN ('appointment.reschedule', 'appointment.cancel')
ON CONFLICT (household_role, permission_id) DO NOTHING;
