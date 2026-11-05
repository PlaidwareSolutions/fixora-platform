-- 0024_identity-diagnosis-permissions.sql (FIX-DIAG-002)
-- owner: customer-identity
--
-- The permissions Diagnosis & AI declares for its case and review routes (FIX-DIAG-002 decision
-- D-5, OD-DIAG-002-01; ADR-0012 R11, R12, R16, R17, R20), landed as a Customer & Identity migration
-- because only Customer & Identity writes identity rows (R11). Expand only: reference rows, no
-- table, no function, no index. Only SQL valid on PostgreSQL 16 and 18.
--
-- 1. identity.permissions: one row per key with its R17 resource type. The four case keys are bound
--    to a property (a case belongs to the property it is about); the reviewer keys to a diagnostic
--    case (the evidence and the completion), or to none (the queue and the trace read). No key
--    carries the R18 recovery mark.
-- 2. identity.role_permissions: platform_admin holds the three reviewer keys (R12; a reviewer is a
--    platform_admin in Wave 2, no new staff role).
-- 3. identity.household_role_permissions: the household owner and member hold the four case keys on
--    their household's properties (R20: a member who is not an owner may create cases for a
--    property they can edit; the same cells as property.update). ON CONFLICT DO NOTHING keeps a
--    replay harmless, as in 0016, 0018, 0019 and 0020.
INSERT INTO identity.permissions (key, resource_type, recovery_allowed)
VALUES
  ('diagnostic.create', 'property', false),
  ('diagnostic.read', 'property', false),
  ('diagnostic.submit', 'property', false),
  ('diagnostic.media.upload', 'property', false),
  ('diagnostic.review.read', NULL, false),
  ('diagnostic.review.complete', 'diagnostic_case', false),
  ('diagnostic.evidence.read', 'diagnostic_case', false)
ON CONFLICT (key) DO NOTHING;

INSERT INTO identity.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM identity.roles r
CROSS JOIN identity.permissions p
WHERE r.key = 'platform_admin'
  AND p.key IN ('diagnostic.review.read', 'diagnostic.review.complete', 'diagnostic.evidence.read')
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO identity.household_role_permissions (household_role, permission_id)
SELECT hr.key, p.id
FROM identity.household_roles hr
CROSS JOIN identity.permissions p
WHERE hr.key IN ('owner', 'member')
  AND p.key IN (
    'diagnostic.create',
    'diagnostic.read',
    'diagnostic.submit',
    'diagnostic.media.upload'
  )
ON CONFLICT (household_role, permission_id) DO NOTHING;
