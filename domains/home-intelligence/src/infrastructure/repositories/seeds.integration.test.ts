import type { Database, Transaction } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { EQUIPMENT_CATEGORIES, SYSTEM_CATEGORIES } from '../../domain/value-objects/categories.js';
import { connectTestDatabase, recordingTransaction } from './home.test-support.js';

/**
 * The category rows of migration `0009` (FIX-HOME-001 decisions D4, D8 and D12). Read-only: this
 * suite writes nothing, and every statement it sends is checked to be a `SELECT`, so its exact-set
 * assertions hold whatever the writing suites add in their own runs. It starts from freshly applied
 * migrations like every suite of the package.
 */

describe('FIX-HOME-001 seeds (read-only): the category keys of 0009', () => {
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

  test('D4: the system categories are exactly the seven keys, equal to the domain constant', async () => {
    const rows = await select<{ key: string }>(
      'SELECT key FROM home.system_categories ORDER BY key COLLATE "C"',
    );
    expect(rows.map((row) => row.key)).toEqual([...SYSTEM_CATEGORIES].sort());
    expect(rows).toHaveLength(7);
  });

  test('D4: the equipment categories are exactly the 24 keys, each under its system, equal to the domain constant', async () => {
    const rows = await select<{ key: string; system_category_key: string }>(
      'SELECT key, system_category_key FROM home.equipment_categories ORDER BY key COLLATE "C"',
    );
    expect(rows).toEqual(
      EQUIPMENT_CATEGORIES.map((item) => ({
        key: item.key,
        system_category_key: item.systemCategory,
      })).sort((x, y) => (x.key < y.key ? -1 : x.key > y.key ? 1 : 0)),
    );
    expect(rows).toHaveLength(24);
  });

  test('D4: the seeds name no wording: each category table holds its keys and creation time only', async () => {
    const columns = await select<{ table_name: string; column_name: string }>(
      "SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'home' AND table_name IN ('system_categories', 'equipment_categories') ORDER BY table_name, column_name",
    );
    expect(columns).toEqual([
      { table_name: 'equipment_categories', column_name: 'created_at' },
      { table_name: 'equipment_categories', column_name: 'key' },
      { table_name: 'equipment_categories', column_name: 'system_category_key' },
      { table_name: 'system_categories', column_name: 'created_at' },
      { table_name: 'system_categories', column_name: 'key' },
    ]);
  });

  test('D8: no property, system, equipment, fact or provenance row is seeded', async () => {
    expect(
      await select(
        `SELECT (SELECT count(*) FROM home.properties)::int AS properties,
                (SELECT count(*) FROM home.property_systems)::int AS systems,
                (SELECT count(*) FROM home.equipment)::int AS equipment,
                (SELECT count(*) FROM home.facts)::int AS facts,
                (SELECT count(*) FROM home.fact_provenance)::int AS provenance`,
      ),
    ).toEqual([{ properties: 0, systems: 0, equipment: 0, facts: 0, provenance: 0 }]);
  });
});
