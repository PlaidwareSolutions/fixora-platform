-- 0032_identity-supply-permissions.sql (FIX-SUP-002)
-- owner: customer-identity
--
-- The permissions Marketplace Supply declares for its command and query routes (FIX-SUP-002
-- decision D3 and section 4 of its plan; ADR-0012 R11, R16, R17), landed as a Customer & Identity
-- migration because only Customer & Identity writes identity rows (R11). Expand only: reference
-- rows, no table, no function, no index. Only SQL valid on PostgreSQL 16 and 18.
--
-- 1. identity.permissions: 24 keys. Ten staff decisions are bound to no resource (the route passes
--    none and no organization: the Authorizer denies an organization id beside such a key) and are
--    mounted under /manage. Eleven administrator keys are bound to the `organization` resource type: the route
--    resolves the organization (supply.contractors.id) from the resource it names, never from a
--    request body (ADR-0012 R9 amendment; FIX-ID-007 hand-off H-3). Three technician self keys are
--    organization-typed as well. No key carries the R18 recovery mark.
-- 2. identity.role_permissions: platform_admin holds the ten staff keys and the eleven administrator
--    keys (R17 (b), as 0030 did for the invitation keys); contractor_admin holds the eleven
--    administrator keys; `technician` holds `contractor.read` and its three self keys. No decision
--    key (approve, reject, verify, activate, confirm) is linked to a partner role: the contractor
--    cannot decide its own technicians (invariant 4). ON CONFLICT DO NOTHING keeps a replay harmless.
INSERT INTO identity.permissions (key, resource_type, recovery_allowed)
VALUES
  ('contractor.create', NULL, false),
  ('technician.step.confirm', NULL, false),
  ('technician.payment-readiness.confirm', NULL, false),
  ('technician.approve', NULL, false),
  ('technician.reject', NULL, false),
  ('technician.activate', NULL, false),
  ('technician.suspend', NULL, false),
  ('credential.verify', NULL, false),
  ('credential.reject', NULL, false),
  ('background-check.record', NULL, false),
  ('contractor.read', 'organization', false),
  ('technician.invite', 'organization', false),
  ('technician.read', 'organization', false),
  ('technician.deactivate', 'organization', false),
  ('technician.skills.set', 'organization', false),
  ('technician.availability.set', 'organization', false),
  ('service-zone.set', 'organization', false),
  ('credential.submit', 'organization', false),
  ('credential.read', 'organization', false),
  ('credential.evidence.upload', 'organization', false),
  ('technician.eligibility.read', 'organization', false),
  ('technician.self.profile.create', 'organization', false),
  ('technician.self.profile.submit', 'organization', false),
  ('technician.self.read', 'organization', false)
ON CONFLICT (key) DO NOTHING;

INSERT INTO identity.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM identity.roles r
CROSS JOIN identity.permissions p
WHERE (r.key = 'platform_admin'
    AND p.key IN (
      'contractor.create',
      'technician.step.confirm',
      'technician.payment-readiness.confirm',
      'technician.approve',
      'technician.reject',
      'technician.activate',
      'technician.suspend',
      'credential.verify',
      'credential.reject',
      'background-check.record'
    ))
  OR (r.key IN ('contractor_admin', 'platform_admin')
    AND p.key IN (
      'contractor.read',
      'technician.invite',
      'technician.read',
      'technician.deactivate',
      'technician.skills.set',
      'technician.availability.set',
      'service-zone.set',
      'credential.submit',
      'credential.read',
      'credential.evidence.upload',
      'technician.eligibility.read'
    ))
  OR (r.key = 'technician'
    AND p.key IN (
      'contractor.read',
      'technician.self.profile.create',
      'technician.self.profile.submit',
      'technician.self.read'
    ))
ON CONFLICT (role_id, permission_id) DO NOTHING;
