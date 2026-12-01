import type { Database, QueryParam, QueryRow } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { householdRepository } from './household-repository.js';
import {
  appRejection,
  connectTestDatabase,
  constraintOf,
  createActiveAccount,
  newId,
} from './identity.test-support.js';
import { roleCatalogRepository } from './role-catalog-repository.js';
import { identityErrorForConstraint, write } from './sql.js';

/**
 * AC-02 against a real PostgreSQL (FIX-ID-001 decisions D5 and D6): the identity schema holds the
 * Wave 1 tables with the columns ADR-0012 assigns here, and each status column and each closed
 * column refuses a value outside its set. A refused insert runs through the repositories' `write`,
 * so it surfaces as `IDENTITY_WRITE_REJECTED` (or, for `role_assignments_scope_id_check`, the
 * FIX-ID-003 D10 code) with that column's own constraint on its cause; a
 * control insert with a valid value succeeds. Structure is read through `information_schema`, which
 * PostgreSQL 16 and 18 present alike (D15).
 */

const WAVE_1_TABLES = [
  'auth_identity_references',
  'communication_preferences',
  'consent_types',
  'consents',
  // 0073_identity-contact-addresses.sql (FIX-ID-008)
  'contact_addresses',
  'deletion_intents',
  'deletion_requests',
  'export_requests',
  'household_invitations',
  'household_members',
  'household_role_permissions',
  'household_roles',
  'households',
  'organization_invitations',
  'organization_memberships',
  'permissions',
  'property_access_grants',
  'role_assignments',
  // FIX-ID-009's identity-role-change-requests migration
  'role_change_requests',
  'role_permissions',
  'roles',
  'terms_acceptances',
  'user_profiles',
  'users',
];

interface ColumnRow extends QueryRow {
  readonly table_name: string;
  readonly column_name: string;
  readonly data_type: string;
  readonly is_nullable: 'YES' | 'NO';
  readonly column_default: string | null;
}

interface Statement {
  readonly sql: string;
  readonly params: readonly QueryParam[];
}

/** One closed column: a refused value naming `constraint`, and a control value that is stored. */
interface ClosedColumnCase {
  readonly column: string;
  readonly constraint: string;
  readonly rejected: () => Statement;
  readonly control: () => Statement;
}

describe('FIX-ID-001 AC-02: the identity schema against a real PostgreSQL', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };
  const adm = (): DatabaseTestAdmin => {
    if (admin === undefined) throw new Error('admin not initialised');
    return admin;
  };
  /** Rows every case refers to, created through the repositories once. */
  const fixture = { userId: '', householdId: '', platformRoleId: '' };

  beforeAll(async () => {
    database = connectTestDatabase();
    admin = createDatabaseTestAdmin(database, {
      applyBundledMigrations: true,
      tables: BUNDLED_MIGRATION_TABLES,
      functions: BUNDLED_MIGRATION_FUNCTIONS,
    });
    await admin.assertDedicated();
    await admin.tearDown();
    await admin.setUp();
    await database.transaction(async (tx) => {
      fixture.userId = (await createActiveAccount(tx)).user.id;
      fixture.householdId = (await householdRepository.createHousehold(tx)).id;
      const homeowner = await roleCatalogRepository.findRoleByKey(tx, 'homeowner');
      if (homeowner === undefined) throw new Error('the seeded homeowner role is missing');
      fixture.platformRoleId = homeowner.id;
    });
  });

  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  test('the identity schema holds exactly the Wave 1 tables', async () => {
    const rows = await adm().rows<{ table_name: string }>(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = 'identity' AND table_type = 'BASE TABLE' ORDER BY table_name",
    );
    expect(rows.map((row) => row.table_name)).toEqual(WAVE_1_TABLES);
  });

  test('the columns ADR-0012 assigns here exist with their types and nullability', async () => {
    const rows = await adm().rows<ColumnRow>(
      "SELECT table_name, column_name, data_type, is_nullable, column_default FROM information_schema.columns WHERE table_schema = 'identity' ORDER BY table_name, column_name",
    );
    const column = (table: string, name: string) =>
      rows.find((row) => row.table_name === table && row.column_name === name);
    expect(column('roles', 'kind')).toMatchObject({ data_type: 'text', is_nullable: 'NO' });
    expect(column('roles', 'scope_type')).toMatchObject({ data_type: 'text', is_nullable: 'NO' });
    expect(column('role_assignments', 'scope_type')).toMatchObject({ is_nullable: 'NO' });
    expect(column('role_assignments', 'scope_id')).toMatchObject({
      data_type: 'uuid',
      is_nullable: 'YES',
    });
    expect(column('permissions', 'resource_type')).toMatchObject({ is_nullable: 'YES' });
    expect(column('permissions', 'recovery_allowed')).toMatchObject({
      data_type: 'boolean',
      is_nullable: 'NO',
      column_default: 'false',
    });
    expect(column('property_access_grants', 'grantee_type')).toMatchObject({
      is_nullable: 'NO',
    });
    expect(column('property_access_grants', 'property_id')).toMatchObject({ data_type: 'uuid' });
    expect(column('household_members', 'household_role')).toMatchObject({ is_nullable: 'NO' });
    // the optimistic-concurrency version on the versioned aggregates only (D6); FIX-ID-007 adds the
    // two organization tables, whose rows carry a version (requirement, Concurrency)
    expect(
      rows.filter((row) => row.column_name === 'version').map((row) => row.table_name),
    ).toEqual([
      // FIX-ID-008: the contact address carries a version
      'contact_addresses',
      'deletion_intents',
      'deletion_requests',
      'export_requests',
      'households',
      'organization_invitations',
      'organization_memberships',
      // FIX-ID-009: a role change request carries a version
      'role_change_requests',
      'users',
    ]);
    // no personal field on the profile in Wave 1 (D7); no secret column for invitations yet
    expect(
      rows.filter((row) => row.table_name === 'user_profiles').map((row) => row.column_name),
    ).toEqual(['created_at', 'updated_at', 'user_id']);
    // no claim, credential or token is stored with a provider identity (ADR-0012 R1)
    expect(
      rows
        .filter((row) => row.table_name === 'auth_identity_references')
        .map((row) => row.column_name),
    ).toEqual(['created_at', 'id', 'provider', 'subject', 'user_id']);
  });

  const insertUser = (status: string): Statement => ({
    sql: 'INSERT INTO identity.users (id, status) VALUES ($1, $2)',
    params: [newId(), status],
  });
  const insertInvitation = (status: string): Statement => ({
    sql: 'INSERT INTO identity.household_invitations (household_id, invited_by_user_id, status) VALUES ($1, $2, $3)',
    params: [fixture.householdId, fixture.userId, status],
  });
  const insertConsent = (overrides: Record<string, QueryParam> = {}): Statement => {
    const values = {
      consent_type: 'marketing',
      scope: 'homeowner_account',
      status: 'GRANTED',
      ...overrides,
    };
    return {
      sql: 'INSERT INTO identity.consents (user_id, consent_type, scope, status) VALUES ($1, $2, $3, $4)',
      params: [fixture.userId, values.consent_type, values.scope, values.status],
    };
  };
  const insertRole = (kind: string, scopeType: string): Statement => ({
    sql: 'INSERT INTO identity.roles (key, kind, scope_type) VALUES ($1, $2, $3)',
    params: [`fixture_${newId().slice(0, 8)}`, kind, scopeType],
  });
  const insertGrant = (granteeType: string, household: boolean, user: boolean): Statement => ({
    sql: 'INSERT INTO identity.property_access_grants (property_id, grantee_type, household_id, user_id) VALUES ($1, $2, $3, $4)',
    params: [
      newId(),
      granteeType,
      household ? fixture.householdId : null,
      user ? fixture.userId : null,
    ],
  });
  // a fresh user per assignment, so the one-active-assignment index never refuses a control insert
  const insertAssignment = (scopeType: string, scopeId: string | null): Statement => ({
    sql: "WITH fresh AS (INSERT INTO identity.users (status) VALUES ('PENDING_VERIFICATION') RETURNING id) INSERT INTO identity.role_assignments (user_id, role_id, scope_type, scope_id) SELECT fresh.id, $1, $2, $3 FROM fresh",
    params: [fixture.platformRoleId, scopeType, scopeId],
  });
  const insertMember = (householdRole: string): Statement => ({
    sql: 'INSERT INTO identity.household_members (household_id, user_id, household_role) VALUES ($1, $2, $3)',
    params: [fixture.householdId, fixture.userId, householdRole],
  });

  const CASES: readonly ClosedColumnCase[] = [
    {
      column: 'users.status',
      constraint: 'users_status_check',
      rejected: () => insertUser('DELETED'),
      control: () => insertUser('PENDING_VERIFICATION'),
    },
    {
      column: 'household_invitations.status',
      constraint: 'household_invitations_status_check',
      rejected: () => insertInvitation('PENDING'),
      // an invitation is inserted as CREATED (household_invitations_status_transition_check)
      control: () => insertInvitation('CREATED'),
    },
    {
      column: 'consents.status',
      constraint: 'consents_status_check',
      rejected: () => insertConsent({ status: 'NOT_GRANTED' }),
      control: () => insertConsent({ status: 'WITHDRAWN' }),
    },
    {
      column: 'consents.scope (identifier grammar)',
      constraint: 'consents_scope_check',
      rejected: () => insertConsent({ scope: 'Jane Doe, 12 Main St' }),
      control: () => insertConsent({ scope: `property:${newId()}` }),
    },
    {
      column: 'consents.consent_type (the five FD-14 keys)',
      constraint: 'consents_consent_type_fkey',
      rejected: () => insertConsent({ consent_type: 'location' }),
      control: () => insertConsent({ consent_type: 'waitlist' }),
    },
    {
      column: 'roles.kind',
      constraint: 'roles_kind_check',
      rejected: () => insertRole('admin', 'platform'),
      control: () => insertRole('partner', 'organization'),
    },
    {
      column: 'roles.scope_type',
      constraint: 'roles_scope_type_check',
      rejected: () => insertRole('staff', 'household'),
      control: () => insertRole('staff', 'market'),
    },
    {
      // PostgreSQL tests CHECK constraints in name order, and the grantee check, which admits only
      // a household or a user grantee too, sorts before the column's own check
      column: 'property_access_grants.grantee_type',
      constraint: 'property_access_grants_grantee_check',
      rejected: () => insertGrant('organization', true, false),
      control: () => insertGrant('household', true, false),
    },
    {
      column: 'property_access_grants grantee (exactly one grantee column)',
      constraint: 'property_access_grants_grantee_check',
      rejected: () => insertGrant('user', true, true),
      control: () => insertGrant('user', false, true),
    },
    {
      column: 'role_assignments.scope_type',
      constraint: 'role_assignments_scope_type_check',
      rejected: () => insertAssignment('household', newId()),
      control: () => insertAssignment('platform', null),
    },
    {
      column: 'role_assignments.scope_id (none for platform)',
      constraint: 'role_assignments_scope_id_check',
      rejected: () => insertAssignment('platform', newId()),
      control: () => insertAssignment('platform', null),
    },
    {
      column: "role_assignments scope type equals the role's",
      constraint: 'role_assignments_role_id_scope_type_fkey',
      rejected: () => insertAssignment('market', newId()),
      control: () => insertAssignment('platform', null),
    },
    {
      column: 'household_members.household_role (owner and member only)',
      constraint: 'household_members_household_role_fkey',
      rejected: () => insertMember('admin'),
      control: () => insertMember('owner'),
    },
  ];

  test.each(CASES)(
    '$column refuses a value outside its set with $constraint; a valid value is stored',
    async ({ constraint, rejected, control }) => {
      const refused = rejected();
      const error = await appRejection(
        db().transaction((tx) => write(tx, refused.sql, refused.params)),
      );
      expect(error.code).toBe(identityErrorForConstraint(constraint).code);
      expect(error.details).toBeUndefined();
      expect(constraintOf(error)).toBe(constraint);
      const valid = control();
      const stored = await db().transaction((tx) => write(tx, valid.sql, valid.params));
      expect(stored.rowCount).toBe(1);
    },
  );
});
