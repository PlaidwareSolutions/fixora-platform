-- 00XX_identity-supply-reference-permissions.sql (FIX-SUP-006; number allotted by the lead at merge)
-- owner: customer-identity
--
-- The permissions Marketplace Supply declares for the FIX-SUP-006 routes (plan decisions D-2 to
-- D-4; exit-readiness plan D-5, founder round 20; ADR-0012 R11, R16, R17), landed as a Customer &
-- Identity migration because only Customer & Identity writes identity rows (R11). Expand only:
-- reference rows, no table, no function, no index. Only SQL valid on PostgreSQL 16 and 18. No trade
-- and no skill is seeded here or anywhere: staff enter HVAC, PLUMBING and ELECTRICAL as data.
--
-- 1. identity.permissions: 5 keys. Three staff keys are bound to no resource and are mounted under
--    /manage: trade.manage (create a trade or a skill, read the trades with their skills),
--    technician.skills.revise (the post-review skill change by staff independent of the company) and
--    technician.availability.override (review m2: the staff fallback write of a technician's
--    availability; OD-W4-11 decided option A, "the technician sets their own", and rejected option C,
--    "both", so the staff write is a new /manage route under this key, and the contractor
--    administrator's write route is retired: it resolves no organization and refuses everyone).
--    Two technician self keys are organization-typed: the route resolves the organization only for
--    the caller's own technician record (technician.self.availability.read, .set). No key carries the
--    R18 recovery mark.
-- 2. identity.role_permissions: platform_admin holds the three staff keys; `technician` holds the two
--    self keys. No partner role holds a staff key (invariant 4: a contractor cannot revise its own
--    technician's skills after review), and no staff role holds a self key (a staff member never acts
--    as a technician). ON CONFLICT DO NOTHING keeps a replay harmless.
-- 3. Not done here: deleting the 0032 grant of technician.availability.set to contractor_admin.
--    db:validate fails closed on every DELETE (DATA-002 finding M7), and no earlier migration revoked
--    a seeded grant. Instead the one route that names technician.availability.set refuses every
--    caller, so that grant decides nothing; its removal waits for a sanctioned revoke path
--    (FIX-SUP-006 plan D-12).
INSERT INTO identity.permissions (key, resource_type, recovery_allowed)
VALUES
  ('trade.manage', NULL, false),
  ('technician.skills.revise', NULL, false),
  ('technician.availability.override', NULL, false),
  ('technician.self.availability.read', 'organization', false),
  ('technician.self.availability.set', 'organization', false)
ON CONFLICT (key) DO NOTHING;

INSERT INTO identity.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM identity.roles r
CROSS JOIN identity.permissions p
WHERE (r.key = 'platform_admin'
    AND p.key IN ('trade.manage', 'technician.skills.revise', 'technician.availability.override'))
  OR (r.key = 'technician'
    AND p.key IN ('technician.self.availability.read', 'technician.self.availability.set'))
ON CONFLICT (role_id, permission_id) DO NOTHING;
