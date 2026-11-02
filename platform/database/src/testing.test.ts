import { describe, expect, test } from 'vitest';

import { createLogger, createMemorySink } from '@fixora/platform-observability';

import { type Database, createDatabaseWithDriver } from './database.js';
import { defaultMigrationsDirectory, readMigrationDirectory } from './migrations/files.js';
import { APPROVED_SCHEMAS } from './schemas.js';
import { createFakeDriver } from './test-support/fake-driver.js';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  TEST_MARKER,
  createDatabaseTestAdmin,
  migrationSql,
} from './testing.js';
import type { QueryParam } from './transaction/params.js';
import type { QueryResult, QueryRow, Transaction } from './transaction/transaction.js';

/**
 * The shared test administration over a fake `Database`: the guard refuses an unmarked schema
 * before any drop, only declared objects are dropped, never with CASCADE, and the statements come
 * in the documented order. The real-database behaviour is exercised by every integration suite.
 */
interface FakeState {
  readonly comments: Map<string, string | null>;
  readonly tables: Set<string>;
  readonly functions: Set<string>;
}

function fakeDatabase(state: FakeState): { database: Database; statements: string[] } {
  const statements: string[] = [];
  const tx: Transaction = {
    query<Row extends QueryRow = QueryRow>(sql: string, params?: readonly QueryParam[]) {
      statements.push(sql.trim().replace(/\s+/g, ' '));
      const first: unknown = params?.[0];
      const key = typeof first === 'string' ? first : '';
      let rows: QueryRow[] = [];
      if (sql.includes('pg_namespace')) {
        rows = [...state.comments].map(([name, comment]) => ({ name, comment }));
      } else if (sql.includes('to_regclass')) {
        rows = [{ present: state.tables.has(key) }];
      } else if (sql.includes('to_regprocedure')) {
        rows = [{ present: state.functions.has(key) }];
      }
      return Promise.resolve({ rows, rowCount: rows.length } as unknown as QueryResult<Row>);
    },
  };
  const database = {
    transaction: <T>(fn: (t: Transaction) => Promise<T>) => fn(tx),
    provisionSchemas: () => {
      statements.push('provisionSchemas()');
      return Promise.resolve();
    },
  } as unknown as Database;
  return { database, statements };
}

const marked = (names: string[]) => new Map(names.map((n) => [n, TEST_MARKER] as const));

describe('migrationSql', () => {
  test('reads a migration of this package by file name and refuses anything else', () => {
    expect(migrationSql('0001_approved-schema-baseline.sql')).toContain(
      'CREATE SCHEMA IF NOT EXISTS',
    );
    for (const bad of ['../package.json', '0001.sql', 'x_y.sql', 7]) {
      expect(() => migrationSql(bad as never)).toThrow(TypeError);
    }
  });
});

describe('createDatabaseTestAdmin', () => {
  test('refuses an unapproved schema, a malformed name, a duplicate and a bad database before anything runs', () => {
    const { database } = fakeDatabase({
      comments: new Map(),
      tables: new Set(),
      functions: new Set(),
    });
    expect(() => createDatabaseTestAdmin({} as never)).toThrow(TypeError);
    expect(() => createDatabaseTestAdmin(database, { tables: ['public.x'] })).toThrow(TypeError);
    expect(() => createDatabaseTestAdmin(database, { tables: ['platform.X'] })).toThrow(TypeError);
    expect(() => createDatabaseTestAdmin(database, { functions: ['platform.fn'] })).toThrow(
      TypeError,
    );
    // FIX-ID-003: a signature may name argument types, in lower case and nothing else
    expect(() => createDatabaseTestAdmin(database, { functions: ['platform.fn(Text)'] })).toThrow(
      TypeError,
    );
    expect(() =>
      createDatabaseTestAdmin(database, { functions: ['platform.fn(text); select 1'] }),
    ).toThrow(TypeError);
    expect(() =>
      createDatabaseTestAdmin(database, {
        functions: ['platform.fn(text)', 'platform.g(text, uuid)'],
      }),
    ).not.toThrow();
    expect(() =>
      createDatabaseTestAdmin(database, { probeTables: [{ name: 'operations.p', columns: '' }] }),
    ).toThrow(TypeError);
    expect(() =>
      createDatabaseTestAdmin(database, { tables: ['platform.a', 'platform.a'] }),
    ).toThrow(TypeError);
    expect(() => createDatabaseTestAdmin(database, { migrations: [''] })).toThrow(TypeError);
  });

  test('assertDedicated refuses when any existing approved schema lacks the marker', async () => {
    const { database } = fakeDatabase({
      comments: new Map([
        ['platform', TEST_MARKER],
        ['operations', 'production'],
      ]),
      tables: new Set(),
      functions: new Set(),
    });
    await expect(createDatabaseTestAdmin(database).assertDedicated()).rejects.toThrow(/operations/);
    const clean = fakeDatabase({
      comments: marked(['platform']),
      tables: new Set(),
      functions: new Set(),
    });
    await expect(
      createDatabaseTestAdmin(clean.database).assertDedicated(),
    ).resolves.toBeUndefined();
  });

  test('setUp provisions, marks all fourteen schemas, applies the migrations in order and creates the probe tables', async () => {
    const { database, statements } = fakeDatabase({
      comments: new Map(),
      tables: new Set(),
      functions: new Set(),
    });
    await createDatabaseTestAdmin(database, {
      migrations: ['CREATE TABLE platform.a (id int);', 'CREATE TABLE platform.b (id int);'],
      probeTables: [{ name: 'operations.p', columns: 'id text PRIMARY KEY' }],
    }).setUp();
    expect(statements[0]).toContain('pg_namespace'); // the dedicated-database check comes first
    expect(statements[1]).toBe('provisionSchemas()');
    const comments = statements.filter((s) => s.startsWith('COMMENT ON SCHEMA'));
    expect(comments).toHaveLength(14);
    expect(comments[0]).toBe(
      `COMMENT ON SCHEMA "${APPROVED_SCHEMAS[0]?.name ?? ''}" IS '${TEST_MARKER}'`,
    );
    expect(statements.slice(16)).toEqual([
      'CREATE TABLE platform.a (id int);',
      'CREATE TABLE platform.b (id int);',
      'CREATE TABLE operations.p (id text PRIMARY KEY)',
    ]);
  });

  test('setUp refuses when an existing approved schema lacks the marker, before marking or creating anything', async () => {
    const { database, statements } = fakeDatabase({
      comments: new Map([['platform', null]]),
      tables: new Set(),
      functions: new Set(),
    });
    await expect(
      createDatabaseTestAdmin(database, {
        migrations: ['CREATE TABLE platform.a (id int);'],
      }).setUp(),
    ).rejects.toThrow(/without the test marker/);
    expect(statements.filter((s) => !s.includes('pg_namespace'))).toEqual([]);
  });

  test('tearDown drops only the declared objects that exist, in order, never with CASCADE, then the marked schemas', async () => {
    const { database, statements } = fakeDatabase({
      comments: marked(['platform', 'operations']),
      tables: new Set(['operations.p', 'platform.a', 'platform.schema_versions']),
      functions: new Set(['platform.fn()']),
    });
    await createDatabaseTestAdmin(database, {
      probeTables: [{ name: 'operations.p', columns: 'id text' }],
      tables: ['platform.a', 'platform.b'],
      functions: ['platform.fn()'],
    }).tearDown();
    const drops = statements.filter((s) => s.startsWith('DROP'));
    expect(drops).toEqual([
      'DROP TABLE operations.p',
      'DROP TABLE platform.a',
      'DROP FUNCTION platform.fn()',
      'DROP TABLE platform.schema_versions',
      'DROP SCHEMA "operations"',
      'DROP SCHEMA "platform"',
    ]);
    expect(statements.some((s) => s.includes('CASCADE'))).toBe(false);
  });

  test('tearDown refuses to drop an object or a schema whose schema is not marked, before dropping it', async () => {
    const unmarkedTable = fakeDatabase({
      comments: new Map([['platform', 'production']]),
      tables: new Set(['platform.a']),
      functions: new Set(),
    });
    await expect(
      createDatabaseTestAdmin(unmarkedTable.database, { tables: ['platform.a'] }).tearDown(),
    ).rejects.toThrow(/without the test marker/);
    expect(unmarkedTable.statements.some((s) => s.startsWith('DROP'))).toBe(false);
    const unmarkedSchema = fakeDatabase({
      comments: new Map([
        ['platform', TEST_MARKER],
        ['growth', null],
      ]),
      tables: new Set(),
      functions: new Set(),
    });
    await expect(createDatabaseTestAdmin(unmarkedSchema.database).tearDown()).rejects.toThrow(
      /growth/,
    );
    expect(unmarkedSchema.statements.filter((s) => s.startsWith('DROP SCHEMA'))).toEqual([]);
  });

  test('the shared bundled drop lists (FIX-ID-001 D14) are frozen, unique and accepted by the administration', () => {
    expect(Object.isFrozen(BUNDLED_MIGRATION_TABLES)).toBe(true);
    expect(Object.isFrozen(BUNDLED_MIGRATION_FUNCTIONS)).toBe(true);
    expect(new Set(BUNDLED_MIGRATION_TABLES).size).toBe(BUNDLED_MIGRATION_TABLES.length);
    expect(BUNDLED_MIGRATION_TABLES).toContain('identity.users');
    expect(BUNDLED_MIGRATION_TABLES.at(-1)).toBe('platform.audit_events');
    expect(BUNDLED_MIGRATION_TABLES).not.toContain('platform.schema_versions');
    const { database } = fakeDatabase({
      comments: new Map(),
      tables: new Set(),
      functions: new Set(),
    });
    expect(() =>
      createDatabaseTestAdmin(database, {
        tables: BUNDLED_MIGRATION_TABLES,
        functions: BUNDLED_MIGRATION_FUNCTIONS,
      }),
    ).not.toThrow();
  });

  test('applyBundledMigrations (FIX-DEP-007 D4) needs a handle of this package, is a boolean and excludes migrations', () => {
    const { database } = fakeDatabase({
      comments: new Map(),
      tables: new Set(),
      functions: new Set(),
    });
    expect(() => createDatabaseTestAdmin(database, { applyBundledMigrations: true })).toThrow(
      /created by createDatabase/,
    );
    const log = createLogger({
      identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
      sink: createMemorySink(),
    });
    const real = createDatabaseWithDriver(createFakeDriver(), log);
    expect(() =>
      createDatabaseTestAdmin(real, {
        applyBundledMigrations: true,
        migrations: ['CREATE TABLE platform.a (id int);'],
      }),
    ).toThrow(/exclusive/);
    expect(() => createDatabaseTestAdmin(real, { applyBundledMigrations: 'yes' as never })).toThrow(
      TypeError,
    );
    expect(() => createDatabaseTestAdmin(real, { applyBundledMigrations: false })).not.toThrow();
  });

  test('applyBundledMigrations: setUp runs the package runner, so the ledger holds every bundled version and the gate passes', async () => {
    const sink = createMemorySink();
    const log = createLogger({
      identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
      sink,
    }).child({ component: 'platform-database' });
    const driver = createFakeDriver();
    const database = createDatabaseWithDriver(driver, log);
    // before: the gate refuses, as it did for the bootstrap suites on the raw-SQL harness
    await expect(database.awaitMigrations({ waitMs: 0 })).rejects.toMatchObject({
      code: 'DATABASE_MIGRATION_PENDING',
    });
    await createDatabaseTestAdmin(database, { applyBundledMigrations: true }).setUp();
    const bundled = await readMigrationDirectory(defaultMigrationsDirectory());
    expect(driver.ledger.map((row) => row.version)).toEqual(
      bundled.files.map((file) => file.version),
    );
    expect(driver.ledger.map((row) => row.checksum)).toEqual(
      bundled.files.map((file) => file.checksum),
    );
    const comments = driver.statements.filter((statement) =>
      statement.startsWith('COMMENT ON SCHEMA'),
    );
    expect(comments).toHaveLength(14); // marked before the runner applied anything
    expect(driver.statements.indexOf(comments.at(-1) ?? '')).toBeLessThan(
      driver.statements.findIndex((statement) =>
        statement.startsWith('SELECT pg_try_advisory_lock'),
      ),
    );
    await expect(database.awaitMigrations({ waitMs: 0 })).resolves.toBeUndefined();
    expect(sink.records.map((r) => r.message)).toContain('database migrations current');
  });
});
