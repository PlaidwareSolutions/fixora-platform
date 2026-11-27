-- 0069_identity-commerce-permissions.sql (FIX-COM-002)
-- owner: customer-identity
--
-- The permissions Commerce declares for its Part 1 routes (FIX-COM-002 plan D-14; ADR-0012 R11, R12,
-- R16, R17, R20), landed as a Customer & Identity migration because only Customer & Identity writes
-- identity rows (R11). Expand only: reference rows. Only SQL valid on PostgreSQL 16 and 18.
--
-- 1. identity.permissions: three homeowner keys bound to a property (a payment belongs to the
--    property of its work order's service request) and four platform keys for staff (the audited
--    fallback of OD-W6-08 option A: capture, refund, reconciliation and the staff read). No key
--    carries the R18 recovery mark.
-- 2. identity.role_permissions: platform_admin holds the four staff keys. No technician or
--    contractor role holds a payment key in Part 1 (their earnings and payout reads are Part 2's).
-- 3. identity.household_role_permissions: the household owner and member hold payment.read; only
--    the owner holds payment.create and payment.authorize. Every command narrows each key to the
--    request's creator (OD-W6-18 option A; OD-SVC-006-03 option C).
--    ON CONFLICT DO NOTHING keeps a replay harmless.
INSERT INTO identity.permissions (key, resource_type, recovery_allowed)
VALUES
  ('payment.read', 'property', false),
  ('payment.create', 'property', false),
  ('payment.authorize', 'property', false),
  ('payment.capture', NULL, false),
  ('payment.refund', NULL, false),
  ('payment.reconcile', NULL, false),
  ('payment.staff-read', NULL, false)
ON CONFLICT (key) DO NOTHING;

INSERT INTO identity.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM identity.roles r
CROSS JOIN identity.permissions p
WHERE r.key = 'platform_admin'
  AND p.key IN (
    'payment.capture',
    'payment.refund',
    'payment.reconcile',
    'payment.staff-read'
  )
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO identity.household_role_permissions (household_role, permission_id)
SELECT hr.key, p.id
FROM identity.household_roles hr
CROSS JOIN identity.permissions p
WHERE (hr.key IN ('owner', 'member') AND p.key = 'payment.read')
  OR (hr.key = 'owner' AND p.key IN ('payment.create', 'payment.authorize'))
ON CONFLICT (household_role, permission_id) DO NOTHING;
