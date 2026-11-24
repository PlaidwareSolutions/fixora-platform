-- 0055_identity-service-execution-permissions.sql (FIX-SVC-002)
-- owner: customer-identity
--
-- The permissions Service Execution declares for its routes (FIX-SVC-002 plan section 6; ADR-0012
-- R11, R12, R16, R17, R20), landed as a Customer & Identity migration because only Customer & Identity
-- writes identity rows (R11). Expand only: reference rows. Only SQL valid on PostgreSQL 16 and 18.
--
-- 1. identity.permissions: four technician keys bound to an organization (the assignee's contractor,
--    ADR-0012 R9); two homeowner keys bound to a property (a work order belongs to the property its
--    service request is about); four platform keys for staff (the audited script of OD-W5-02, the
--    sign-off a person records at the homeowner's explicit instruction under OD-W5-09, and the
--    confirmation of the path a technician recorded after a rejected scope change under OD-W5-06).
--    No key carries the R18 recovery mark.
-- 2. identity.role_permissions: the `technician` role holds the four technician keys; platform_admin
--    holds the four staff keys. Staff hold no technician key: a staff member never acts as a
--    technician, and no staff key reaches a homeowner decision.
-- 3. identity.household_role_permissions: the household owner and member read work orders; only the
--    owner holds scope-change.decide, and the command narrows it to the request's creator (OD-W5-05).
--    ON CONFLICT DO NOTHING keeps a replay harmless.
INSERT INTO identity.permissions (key, resource_type, recovery_allowed)
VALUES
  ('technician.work-order.read', 'organization', false),
  ('technician.work-order.progress', 'organization', false),
  ('technician.work-order.record', 'organization', false),
  ('technician.work-order.scope', 'organization', false),
  ('work-order.read', 'property', false),
  ('scope-change.decide', 'property', false),
  ('work-order.create', NULL, false),
  ('work-order.homeowner-instruction', NULL, false),
  ('work-order.rejection-path.confirm', NULL, false),
  ('work-order.staff-read', NULL, false)
ON CONFLICT (key) DO NOTHING;

INSERT INTO identity.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM identity.roles r
CROSS JOIN identity.permissions p
WHERE (r.key = 'platform_admin'
    AND p.key IN (
      'work-order.create',
      'work-order.homeowner-instruction',
      'work-order.rejection-path.confirm',
      'work-order.staff-read'
    ))
  OR (r.key = 'technician'
    AND p.key IN (
      'technician.work-order.read',
      'technician.work-order.progress',
      'technician.work-order.record',
      'technician.work-order.scope'
    ))
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO identity.household_role_permissions (household_role, permission_id)
SELECT hr.key, p.id
FROM identity.household_roles hr
CROSS JOIN identity.permissions p
WHERE (hr.key IN ('owner', 'member') AND p.key = 'work-order.read')
  OR (hr.key = 'owner' AND p.key = 'scope-change.decide')
ON CONFLICT (household_role, permission_id) DO NOTHING;
