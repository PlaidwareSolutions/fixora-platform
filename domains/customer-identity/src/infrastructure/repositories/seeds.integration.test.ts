import type { Database, Transaction } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { pinMessage, pinnedNames, sortedNames } from '@fixora/test-utils/pins';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { CONSENT_TYPES } from '../../domain/aggregates/consent-ledger.js';
import { HOUSEHOLD_ROLES } from '../../domain/aggregates/household.js';
import { connectTestDatabase, recordingTransaction } from './identity.test-support.js';
import { roleCatalogRepository } from './role-catalog-repository.js';

/**
 * AC-05 and AC-06 over the reference rows of migration `0007` (FIX-ID-001 decisions D4, D8 and
 * D14). Read-only: this suite writes nothing, and every statement it sends is checked to be a
 * `SELECT`, so its exact-set assertions hold whatever the writing suites add in their own runs.
 * It starts from freshly applied migrations like every suite of the package.
 */

const pin = (name: string) => new URL(`./pins/${name}.txt`, import.meta.url);
const UPDATE_PINS =
  'cd domains/customer-identity && FIXORA_UPDATE_PINS=1 DATABASE_URL=<your own test database> ./node_modules/.bin/vitest run --config vitest.integration.config.ts src/infrastructure/repositories/seeds.integration.test.ts';

describe('FIX-ID-001 seeds (read-only): the reference data of 0007', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const statements: string[] = [];
  /** One read in its own transaction, through the statement recorder. */
  const read = <T>(fn: (tx: Transaction) => Promise<T>): Promise<T> => {
    if (database === undefined) throw new Error('database not initialised');
    return database.transaction((tx) => fn(recordingTransaction(tx, statements)));
  };
  const select = async <Row extends Record<string, unknown>>(sql: string): Promise<Row[]> =>
    read(async (tx) => [...(await tx.query<Row>(sql)).rows]);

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
  });

  afterAll(async () => {
    try {
      // the suite stayed read-only: every statement it sent was a SELECT
      expect(statements.length).toBeGreaterThan(0);
      for (const sql of statements) expect(sql).toMatch(/^SELECT\b/);
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  test('AC-06: the role catalog is homeowner (customer, platform) and platform_admin (staff, platform), and since FIX-ID-007 the two partner organization roles (R8, R12)', async () => {
    expect(await select('SELECT key, kind, scope_type FROM identity.roles ORDER BY key')).toEqual([
      { key: 'contractor_admin', kind: 'partner', scope_type: 'organization' },
      { key: 'homeowner', kind: 'customer', scope_type: 'platform' },
      { key: 'platform_admin', kind: 'staff', scope_type: 'platform' },
      { key: 'technician', kind: 'partner', scope_type: 'organization' },
    ]);
    const roles = await read((tx) => roleCatalogRepository.listRoles(tx));
    expect(roles.map((role) => [role.key, role.kind, role.scopeType])).toEqual([
      ['contractor_admin', 'partner', 'organization'],
      ['homeowner', 'customer', 'platform'],
      ['platform_admin', 'staff', 'platform'],
      ['technician', 'partner', 'organization'],
    ]);
  });

  test('AC-06: 0007 seeds no permission, no role-permission link and no assignment (R11, R12); the permission rows and links are those later Customer & Identity migrations add', async () => {
    expect(
      await select('SELECT (SELECT count(*) FROM identity.role_assignments)::int AS assignments'),
    ).toEqual([{ assignments: 0 }]);
    // Every permission key and every role-permission link, by name, one per line (src/pins/,
    // docs/implementation/derived-count-pins-plan.md): the later Customer & Identity migrations add
    // them, and the per-suite matrices (apps/api authorization-matrix, home-, risk-permissions) hold
    // which requirement needs which. A key or link cannot appear or disappear unnoticed.
    const keys = await select<{ key: string }>(
      'SELECT key FROM identity.permissions ORDER BY key COLLATE "C"',
    );
    const keyNames = keys.map((row) => row.key);
    expect(
      sortedNames(keyNames),
      pinMessage(pin('permission-keys'), keyNames, UPDATE_PINS),
    ).toEqual(pinnedNames(pin('permission-keys'), keyNames));
    expect(keyNames).toContain('account.close');
    const links = await select<{ link: string }>(
      "SELECT r.key || ' ' || p.key AS link FROM identity.role_permissions l JOIN identity.roles r ON r.id = l.role_id JOIN identity.permissions p ON p.id = l.permission_id",
    );
    const linkNames = links.map((row) => row.link);
    expect(
      sortedNames(linkNames),
      pinMessage(pin('role-permission-links'), linkNames, UPDATE_PINS),
    ).toEqual(pinnedNames(pin('role-permission-links'), linkNames));
  });

  test('AC-06: the household roles are exactly owner and member, and neither is a Role row (R13, R20)', async () => {
    const keys = await select<{ key: string }>(
      'SELECT key FROM identity.household_roles ORDER BY key',
    );
    expect(keys.map((row) => row.key)).toEqual([...HOUSEHOLD_ROLES].sort());
    expect(
      await select(
        'SELECT r.key FROM identity.roles r JOIN identity.household_roles h ON h.key = r.key',
      ),
    ).toEqual([]);
  });

  test('AC-05: the consent types are exactly the five of FD-14 as amended, equal to the domain constant', async () => {
    const keys = await select<{ key: string }>(
      'SELECT key FROM identity.consent_types ORDER BY key',
    );
    expect(keys.map((row) => row.key)).toEqual([...CONSENT_TYPES].sort());
    expect(keys).toHaveLength(5);
  });

  test('the seeds name no wording: each vocabulary table holds its key and creation time only', async () => {
    const columns = await select<{ table_name: string; column_name: string }>(
      "SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'identity' AND table_name IN ('consent_types', 'household_roles') ORDER BY table_name, column_name",
    );
    expect(columns).toEqual([
      { table_name: 'consent_types', column_name: 'created_at' },
      { table_name: 'consent_types', column_name: 'key' },
      { table_name: 'household_roles', column_name: 'created_at' },
      { table_name: 'household_roles', column_name: 'key' },
    ]);
  });
});
