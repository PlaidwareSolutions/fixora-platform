-- 0019_identity-authorization-matrix.sql (FIX-ID-005)
-- owner: customer-identity
--
-- The authorization matrix the Customer & Identity Authorizer reads (FIX-ID-005 decisions D5 and
-- D6; ADR-0012 R11, R12, R13, R16, R17, R20; the founder's decision OD-ID-005-01 of 2026-11-02).
-- Expand only: one reference table, its index and seed rows; no function, no backfill. Only SQL
-- valid on PostgreSQL 16 and 18.
--
-- 1. identity.household_role_permissions: which household roles hold which resource-bound
--    permissions on their own household and on the properties that household holds a grant to
--    (R13, R14, R17 (a)). The storage FIX-HOME-002's input I-1 waits for. Household roles are never
--    Role rows, so these links are not identity.role_permissions rows.
-- 2. identity.role_permissions: homeowner holds the self-service keys of the FIX-ID-002 permission
--    table (eleven keys, none with a resource type, R17) and property.list (FIX-HOME-002 input I-1);
--    platform_admin holds the privileged identity keys (FIX-ID-002 table; R17 (b) for the
--    resource-bound ones). account.register and account.read are allowed to every authenticated
--    principal by the Authorizer itself and are linked to no role.
-- 3. identity.household_role_permissions: owner holds the household administration keys and every
--    property key; member holds viewing the household and viewing and editing property details
--    (OD-ID-005-01; the member cells of property.create, property.activate and property.archive
--    deny until OD-HOME-002-01 is decided). No platform_admin link to household.read or
--    household-member.list: a support view is a business choice (OD-ID-005-02, denies meanwhile).
--    ON CONFLICT DO NOTHING keeps a replay harmless, as in 0007, 0015, 0016 and 0018.
CREATE TABLE identity.household_role_permissions (
  household_role text NOT NULL REFERENCES identity.household_roles (key),
  permission_id uuid NOT NULL REFERENCES identity.permissions (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT household_role_permissions_pkey PRIMARY KEY (household_role, permission_id)
);

CREATE INDEX household_role_permissions_permission_id_idx
  ON identity.household_role_permissions (permission_id);

COMMENT ON TABLE identity.household_role_permissions IS 'INTERNAL. Which household roles hold which resource-bound permissions on their household and its granted properties (ADR-0012 R13, R14, R17 (a), R20; FIX-ID-005 D6); written only by Customer & Identity migrations (R11).';

INSERT INTO identity.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM identity.roles r
CROSS JOIN identity.permissions p
WHERE r.key = 'homeowner'
  AND p.key IN (
    'permission.list',
    'property-access.list',
    'consent.read',
    'consent.grant',
    'consent.withdraw',
    'terms.accept',
    'communication-preference.read',
    'communication-preference.update',
    'account.close',
    'household.create',
    'household-invitation.accept',
    'property.list'
  )
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO identity.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM identity.roles r
CROSS JOIN identity.permissions p
WHERE r.key = 'platform_admin'
  AND p.key IN (
    'user.suspend',
    'user.reinstate',
    'user.close',
    'role.assign',
    'role.revoke',
    'property-access.grant',
    'property-access.revoke'
  )
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO identity.household_role_permissions (household_role, permission_id)
SELECT 'owner', p.id
FROM identity.permissions p
WHERE p.key IN (
    'household.read',
    'household-member.list',
    'household.invite',
    'property-access.revoke',
    'property.create',
    'property.read',
    'property.update',
    'property.activate',
    'property.archive',
    'equipment.write',
    'fact.dispute'
  )
ON CONFLICT (household_role, permission_id) DO NOTHING;

INSERT INTO identity.household_role_permissions (household_role, permission_id)
SELECT 'member', p.id
FROM identity.permissions p
WHERE p.key IN (
    'household.read',
    'household-member.list',
    'property.read',
    'property.update',
    'equipment.write',
    'fact.dispute'
  )
ON CONFLICT (household_role, permission_id) DO NOTHING;
