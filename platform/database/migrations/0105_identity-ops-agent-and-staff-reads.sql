-- 0105_identity-ops-agent-and-staff-reads.sql (FIX-ID-009; version provisional, renumbered at merge)
-- owner: customer-identity
--
-- The Wave 8 staff role and the staff administration read keys (FIX-ID-009 plan decisions D-1 to
-- D-5; founder round 23, OD-W8-03 option B and OD-W8-06 option A; ADR-0012 R8 to R12, R16, R17 and
-- its amendment of 2026-11-28). Expand only: reference rows, no table, no function, no index. Only
-- SQL valid on PostgreSQL 16 and 18. ON CONFLICT DO NOTHING keeps a replay harmless.
--
-- 1. identity.roles: `ops_agent`, kind `staff`, scope `platform` until a second market (OD-W8-03 B;
--    ADR-0012 role table amended). No `management` role (OD-0012-3: not now), no `market_admin`.
-- 2. identity.role_permissions: `ops_agent` holds exactly the dispatch keys (Fulfillment, 0043 and
--    0048), the credential review keys of Supply's 0032 (read, verify, reject) and the credential
--    review queue read of 0091 (credential.review.read; FIX-SUP-007 hand-off H-1, carried out by
--    the owner's decision in founder round 32). No diagnostic review key. Since founder round 33
--    (OD-ID-009-01 option C) it also holds user.read and user.contact.reveal (item 3), and four staff
--    reads: technician.read and technician.eligibility.read (Supply, 0032; organization-typed, so
--    held through this platform assignment they read any company's technicians, as platform_admin
--    does, R17 (b)), risk.eligibility-block.read (0035) and risk.manual-override.read (0037). No key
--    that overrides, decides or writes. It holds no money,
--    policy, role-change, account-closure, user, risk or reviewer key. The case and queue keys arrive
--    with FIX-OPS-002, which links them (hand-off H-1). platform_admin keeps every link it has.
-- 3. identity.permissions: four staff read keys with no resource type and no recovery mark, held by
--    platform_admin only (R12): user.read (list and get users: identifiers, status and assignments
--    only), user.find-by-email (the named permission of OD-W8-06 for an exact email lookup),
--    user.contact.reveal (the logged reveal of a person's contact addresses) and
--    role-assignment.read (role assignments and role-change requests). ops_agent holds user.read and
--    user.contact.reveal and not user.find-by-email or role-assignment.read (founder round 33,
--    OD-ID-009-01 option C). The reveal is a power action with a required reason (founder round 33,
--    OD-ID-009-02 point 2), enforced by the API, not here.
INSERT INTO identity.roles (key, kind, scope_type)
VALUES ('ops_agent', 'staff', 'platform')
ON CONFLICT (key) DO NOTHING;

INSERT INTO identity.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM identity.roles r
CROSS JOIN identity.permissions p
WHERE r.key = 'ops_agent'
  AND p.key IN (
    'dispatch.assign',
    'dispatch.escalate',
    'dispatch.exception.read',
    'dispatch.match',
    'credential.read',
    'credential.verify',
    'credential.reject',
    'credential.review.read',
    -- founder round 33 addition: staff reads only, nothing that overrides, decides or writes
    'technician.read',
    'technician.eligibility.read',
    'risk.eligibility-block.read',
    'risk.manual-override.read'
  )
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO identity.permissions (key, resource_type, recovery_allowed)
VALUES
  ('user.read', NULL, false),
  ('user.find-by-email', NULL, false),
  ('user.contact.reveal', NULL, false),
  ('role-assignment.read', NULL, false)
ON CONFLICT (key) DO NOTHING;

INSERT INTO identity.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM identity.roles r
CROSS JOIN identity.permissions p
WHERE r.key = 'platform_admin'
  AND p.key IN ('user.read', 'user.find-by-email', 'user.contact.reveal', 'role-assignment.read')
ON CONFLICT (role_id, permission_id) DO NOTHING;

-- founder round 33, OD-ID-009-01 option C: an operations agent reads users and may reveal contact
-- details (a logged power action with a reason); no email lookup and no role-assignment read
INSERT INTO identity.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM identity.roles r
CROSS JOIN identity.permissions p
WHERE r.key = 'ops_agent'
  AND p.key IN ('user.read', 'user.contact.reveal')
ON CONFLICT (role_id, permission_id) DO NOTHING;
