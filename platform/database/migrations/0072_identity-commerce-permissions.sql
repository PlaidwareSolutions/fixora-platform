-- 0072_identity-commerce-permissions.sql (FIX-COM-002)
-- owner: customer-identity
--
-- The permissions Commerce declares for its Part 1 routes (FIX-COM-002 plan D-14; ADR-0012 R11, R12,
-- R15, R16, R17, R20), landed as a Customer & Identity migration because only Customer & Identity
-- writes identity rows (R11). Expand only: reference rows. Only SQL valid on PostgreSQL 16 and 18.
--
-- 1. identity.permissions: three homeowner keys with no resource type (each route checks them on the
--    caller's own user resource, as the identity self-service and notification keys are) and four
--    platform keys for staff (the audited fallback of OD-W6-08 option A: capture, refund,
--    reconciliation and the staff read). No key carries the R18 recovery mark.
-- 2. identity.role_permissions: the `homeowner` role holds the three homeowner keys; every command
--    narrows them to the request's creator (OD-W6-18 option A; OD-SVC-006-03 option C), so payer
--    authority is the creator's, never a household role's: ADR-0012 R15 holds, and NO household-role
--    link is added. platform_admin holds the four staff keys. No technician or contractor role holds
--    a payment key in Part 1 (their earnings and payout reads are Part 2's).
--    ON CONFLICT DO NOTHING keeps a replay harmless.
INSERT INTO identity.permissions (key, resource_type, recovery_allowed)
VALUES
  ('payment.read', NULL, false),
  ('payment.create', NULL, false),
  ('payment.authorize', NULL, false),
  ('payment.capture', NULL, false),
  ('payment.refund', NULL, false),
  ('payment.reconcile', NULL, false),
  ('payment.staff-read', NULL, false)
ON CONFLICT (key) DO NOTHING;

INSERT INTO identity.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM identity.roles r
CROSS JOIN identity.permissions p
WHERE (r.key = 'homeowner'
    AND p.key IN (
      'payment.read',
      'payment.create',
      'payment.authorize'
    ))
  OR (r.key = 'platform_admin'
    AND p.key IN (
      'payment.capture',
      'payment.refund',
      'payment.reconcile',
      'payment.staff-read'
    ))
ON CONFLICT (role_id, permission_id) DO NOTHING;
