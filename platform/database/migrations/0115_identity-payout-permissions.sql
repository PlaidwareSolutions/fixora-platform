-- 0115_identity-payout-permissions.sql (FIX-COM-002 Part 3; provisional number, renumbered by the queue if another lane merges first)
-- owner: customer-identity
--
-- The permissions Commerce declares for its payout routes (FIX-COM-002 plan P3-D10; ADR-0012 R11,
-- R12, R15, R16, R17, R20), landed as a Customer & Identity migration because only Customer &
-- Identity writes identity rows (R11). Expand only: reference rows. Only SQL valid on PostgreSQL 16
-- and 18.
--
-- 1. identity.permissions: two platform keys for staff (the audited fallback of OD-W6-08 option A):
--    evaluating a payout's eligibility and releasing an eligible payout (OD-W6-07 option A, founder
--    round 34: a person releases each payout). No key carries the R18 recovery mark.
-- 2. identity.role_permissions: platform_admin holds both, as it holds the other staff money keys;
--    no household, technician or contractor role holds a payout key.
--    ON CONFLICT DO NOTHING keeps a replay harmless.
INSERT INTO identity.permissions (key, resource_type, recovery_allowed)
VALUES
  ('payout.evaluate', NULL, false),
  ('payout.release', NULL, false)
ON CONFLICT (key) DO NOTHING;

INSERT INTO identity.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM identity.roles r
CROSS JOIN identity.permissions p
WHERE r.key = 'platform_admin'
  AND p.key IN (
    'payout.evaluate',
    'payout.release'
  )
ON CONFLICT (role_id, permission_id) DO NOTHING;
