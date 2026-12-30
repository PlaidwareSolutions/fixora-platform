import { describe, expect, test } from 'vitest';

import { createLogger, createMemorySink } from '@fixora/platform-observability';

import { type Database, createDatabaseWithDriver } from './database.js';
import { defaultMigrationsDirectory, readMigrationDirectory } from './migrations/files.js';
import { APPROVED_SCHEMAS } from './schemas.js';
import { createFakeDriver } from './test-support/fake-driver.js';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  T1_PLATFORM_TABLES,
  TEST_MARKER,
  assertSingleDomainWrites,
  createDatabaseTestAdmin,
  dropOrder,
  migrationSql,
  recordTransactionWrites,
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
      const names = Array.isArray(first) ? (first as readonly string[]) : [];
      let rows: QueryRow[] = [];
      if (sql.includes('pg_namespace')) {
        rows = [...state.comments].map(([name, comment]) => ({ name, comment }));
      } else if (sql.includes('to_regclass')) {
        rows = names.filter((name) => state.tables.has(name)).map((name) => ({ name }));
      } else if (sql.includes('to_regprocedure')) {
        rows = names.filter((name) => state.functions.has(name)).map((name) => ({ name }));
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

  test('tearDown drops many tables one statement each, in order, a limited number to a transaction', async () => {
    const tables = Array.from({ length: 95 }, (_, i) => `platform.t${String(i)}`);
    const { database, statements } = fakeDatabase({
      comments: marked(['platform']),
      tables: new Set(tables),
      functions: new Set(),
    });
    const drops: number[] = [];
    const counting = {
      ...database,
      transaction: async <T>(fn: (tx: Transaction) => Promise<T>): Promise<T> => {
        const before = statements.length;
        const result = await database.transaction(fn);
        drops.push(statements.slice(before).filter((sql) => sql.startsWith('DROP TABLE')).length);
        return result;
      },
    };
    await createDatabaseTestAdmin(counting, { tables }).tearDown();
    expect(statements.filter((sql) => sql.startsWith('DROP TABLE'))).toEqual(
      tables.map((table) => `DROP TABLE ${table}`),
    );
    expect(drops.filter((count) => count > 0)).toEqual([40, 40, 15]);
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
    // sorted by code point, one per line (derived-count-pins-plan.md); tearDown derives the drop order
    for (const list of [BUNDLED_MIGRATION_TABLES, BUNDLED_MIGRATION_FUNCTIONS])
      expect([...list]).toEqual([...list].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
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

  test('dropOrder drops a table only after every listed table that references it', () => {
    const edges = [
      { child: 'a.child', parent: 'a.parent' },
      { child: 'a.grandchild', parent: 'a.child' },
      { child: 'a.parent', parent: 'a.parent' }, // a self-reference never blocks
      { child: 'b.unlisted', parent: 'a.parent' }, // an unlisted child is not this teardown's
    ];
    expect(dropOrder(['a.parent', 'a.child', 'a.grandchild', 'a.other'], edges)).toEqual([
      'a.grandchild',
      'a.child',
      'a.parent',
      'a.other',
    ]);
    // ties keep the listed order; a cycle keeps the listed order for what remains
    expect(dropOrder(['x.b', 'x.a'], [])).toEqual(['x.b', 'x.a']);
    const cycle = [
      { child: 'c.one', parent: 'c.two' },
      { child: 'c.two', parent: 'c.one' },
    ];
    expect(dropOrder(['c.one', 'c.two', 'c.free'], cycle)).toEqual(['c.free', 'c.one', 'c.two']);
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
    // it reads and applies every migration there is, more with each release: a moment alone, close to
    // vitest's 5 s on a busy CI machine
  }, 20_000);
});

describe('recordTransactionWrites and assertSingleDomainWrites (ADR-0011 T1, FIX-ID-002 D15)', () => {
  /** A database whose statistics view answers from `counts`, which each statement may change. */
  function statsDatabase(counts: Map<string, number>) {
    const statements: string[] = [];
    let closed = 0;
    const tx: Transaction = {
      query<Row extends QueryRow = QueryRow>(sql: string) {
        statements.push(sql.trim().replace(/\s+/g, ' '));
        let rows: QueryRow[] = [];
        if (sql.includes('pg_stat_xact_user_tables')) {
          rows = [...counts].map(([table, changed]) => {
            const [schema, name] = table.split('.');
            return { schema, name, changed: String(changed) };
          });
        } else {
          const table = /^(?:INSERT INTO|UPDATE|DELETE FROM) (\S+)/.exec(sql)?.[1];
          if (table !== undefined) counts.set(table, (counts.get(table) ?? 0) + 1);
        }
        return Promise.resolve({ rows, rowCount: rows.length } as unknown as QueryResult<Row>);
      },
    };
    const database = {
      transaction: <T>(fn: (t: Transaction) => Promise<T>) => fn(tx),
      close: () => {
        closed += 1;
        return Promise.resolve();
      },
    } as unknown as Database;
    return { database, statements, closed: () => closed };
  }

  test('records the tables whose counts grew during the transaction, not those an earlier unreported transaction left', async () => {
    // an earlier transaction on the connection left counts the backend has not reported yet
    const fake = statsDatabase(new Map([['operations.earlier', 3]]));
    const recording = recordTransactionWrites(fake.database);
    const value = await recording.transaction(async (tx) => {
      await tx.query('UPDATE identity.users SET x = 1');
      await tx.query('INSERT INTO platform.audit_events VALUES (1)');
      return 'done';
    });
    expect(value).toBe('done');
    expect(recording.writes).toEqual([
      { tables: ['identity.users', 'platform.audit_events'], schemas: ['identity', 'platform'] },
    ]);
    expect(fake.statements.filter((sql) => sql.includes('pg_stat_xact_user_tables'))).toHaveLength(
      2,
    );
    expect(Object.isFrozen(recording.writes[0])).toBe(true);
    await recording.close();
    expect(fake.closed()).toBe(1);
  });

  test('a transaction whose work rejects records nothing and rejects with the same error', async () => {
    const recording = recordTransactionWrites(statsDatabase(new Map()).database);
    const failure = new Error('fixture failure');
    await expect(
      recording.transaction(async (tx) => {
        await tx.query('INSERT INTO identity.users VALUES (1)');
        throw failure;
      }),
    ).rejects.toBe(failure);
    expect(recording.writes).toEqual([]);
    expect(() => recordTransactionWrites({} as never)).toThrow(TypeError);
  });

  test('one domain schema plus the audit, outbox and idempotency tables passes; two domains, another platform table or the wrong domain fails', () => {
    const one = {
      tables: [
        'identity.users',
        'platform.audit_events',
        'platform.idempotency_records',
        'platform.outbox_events',
      ],
      schemas: ['identity', 'platform'],
    };
    expect(() => {
      assertSingleDomainWrites(one, { domain: 'identity' });
    }).not.toThrow();
    expect(() => {
      assertSingleDomainWrites([{ tables: [], schemas: [] }, one]);
    }).not.toThrow();
    expect(() => {
      assertSingleDomainWrites({
        tables: ['home.properties', 'identity.users'],
        schemas: ['home', 'identity'],
      });
    }).toThrow(/transaction 1 wrote 2 domain schemas \(home, identity\)/);
    expect(() => {
      assertSingleDomainWrites({
        tables: ['identity.users', 'platform.scheduled_jobs'],
        schemas: ['identity', 'platform'],
      });
    }).toThrow(/platform tables outside audit, outbox and idempotency: platform\.scheduled_jobs/);
    expect(() => {
      assertSingleDomainWrites(one, { domain: 'home' });
    }).toThrow(/wrote identity, not home/);
    expect(() => {
      assertSingleDomainWrites(one, { domain: 'nowhere' });
    }).toThrow(TypeError);
    expect([...T1_PLATFORM_TABLES]).toEqual([
      'platform.audit_events',
      'platform.idempotency_records',
      'platform.outbox_events',
    ]);
  });
});
