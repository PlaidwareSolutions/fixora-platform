-- 0020_identity-risk-permissions.sql (FIX-RISK-005)
-- owner: customer-identity
--
-- The permissions Trust & Risk declares for its authoring routes (FIX-RISK-005 decision D6; the
-- plan's section 1.2.2; FIX-RISK-002 decision D3 and hand-off H-9; ADR-0012 R11, R12, R16, R17),
-- landed as a Customer & Identity migration because only Customer & Identity writes identity rows
-- (R11; OD-ID-001-03). Expand only: reference rows, no table, no function, no index. Only SQL valid
-- on PostgreSQL 16 and 18. FIX-ID-005 holds 0019 (founder decision 2026-11-03), so this is 0020;
-- db:validate needs contiguous versions, so it passes once FIX-ID-005 has merged (hand-off H-7).
--
-- 1. One identity.permissions row per key, with its resource type: none for the four keys whose
--    request names no existing resource (create, the catalogue read, place, the hold read; R17),
--    policy_version, policy_decision or retention_hold for the others. No key carries the R18
--    recovery mark.
-- 2. identity.role_permissions: platform_admin holds all ten (R12), the only Wave 1 staff role. No
--    homeowner, household-role or market link (R9). Listing platform_admin as the holder of the
--    three hold keys decides nothing of FD-14 F-6 (who may place or release a hold), which stays
--    with the founder and counsel. ON CONFLICT DO NOTHING keeps a replay harmless, as in 0007, 0015,
--    0016 and 0018.
INSERT INTO identity.permissions (key, resource_type, recovery_allowed)
VALUES
  ('policy-version.create', NULL, false),
  ('policy-version.validate', 'policy_version', false),
  ('policy-version.approve', 'policy_version', false),
  ('policy-version.activate', 'policy_version', false),
  ('policy-version.retire', 'policy_version', false),
  ('policy-version.read', NULL, false),
  ('policy-decision.read', 'policy_decision', false),
  ('retention-hold.place', NULL, false),
  ('retention-hold.release', 'retention_hold', false),
  ('retention-hold.read', NULL, false)
ON CONFLICT (key) DO NOTHING;

INSERT INTO identity.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM identity.roles r
CROSS JOIN identity.permissions p
WHERE r.key = 'platform_admin'
  AND p.key IN (
    'policy-version.create',
    'policy-version.validate',
    'policy-version.approve',
    'policy-version.activate',
    'policy-version.retire',
    'policy-version.read',
    'policy-decision.read',
    'retention-hold.place',
    'retention-hold.release',
    'retention-hold.read'
  )
ON CONFLICT (role_id, permission_id) DO NOTHING;
