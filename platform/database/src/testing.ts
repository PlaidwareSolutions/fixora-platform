/**
 * @fixora/platform-database/testing (FIX-EVT-004, decision D5).
 *
 * Test-only administration of the dedicated integration-test database, shared by every package
 * whose suite needs a real PostgreSQL (the audit and outbox suites carried copies until FIX-EVT-004
 * replaced them with this one implementation). It uses only the public API of this package, never the driver,
 * except for `applyBundledMigrations` (FIX-DEP-007 D4), which runs the package's own migration runner on the
 * handle's pool so the ledger and the structure match as `pnpm db:migrate` leaves them. The guard is
 * the same for every suite: an approved schema, and anything inside it, is touched only when the
 * schema carries exactly `TEST_MARKER` as its PostgreSQL comment, which only these suites write.
 * Nothing is inferred from the database name, `DROP SCHEMA` is never `CASCADE`, no database is
 * ever created or dropped, no schema outside the approved set is touched, and only the objects a
 * suite declares are removed. `setUp` and `tearDown` refuse before touching anything when any
 * existing approved schema lacks the marker (one snapshot of the schema comments per call).
 * Test-only by contract: the shared lint preset refuses this entry outside test files.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { type Database, handleInternals } from './database.js';
import { runMigrations } from './migrations/runner.js';
import { APPROVED_SCHEMAS, isApprovedSchema } from './schemas.js';
import type { QueryParam } from './transaction/params.js';
import type { QueryRow } from './transaction/transaction.js';

/** The marker every database suite writes as the comment of a schema it created. */
export const TEST_MARKER =
  'FIX-DATA-001 integration test schema: created by the platform-database test suite; safe to drop';

const MIGRATION_FILE = /^\d{4}_[a-z0-9-]+\.sql$/;
const QUALIFIED_NAME = /^([a-z][a-z0-9_]*)\.([a-z][a-z0-9_]*)$/;
const QUALIFIED_FUNCTION = /^([a-z][a-z0-9_]*)\.([a-z][a-z0-9_]*)\(\)$/;

/** The text of one migration this package owns, by file name, for a suite that applies it itself. */
export function migrationSql(fileName: string): string {
  if (typeof fileName !== 'string' || !MIGRATION_FILE.test(fileName)) {
    throw new TypeError(
      'migrationSql: fileName must be a migration file name such as 0001_name.sql',
    );
  }
  return readFileSync(fileURLToPath(new URL(`../migrations/${fileName}`, import.meta.url)), 'utf8');
}

export interface ProbeTableSpec {
  /** Schema-qualified name in an approved schema, for example `operations.evt004_probe_effect`. */
  readonly name: string;
  /** The column list of the `CREATE TABLE`, for example `id text PRIMARY KEY, state text NOT NULL`. */
  readonly columns: string;
}

export interface DatabaseTestAdminOptions {
  /** Migration SQL applied in order by `setUp`, after the schemas are provisioned and marked. */
  readonly migrations?: readonly string[];
  /**
   * FIX-DEP-007 D4: `setUp` applies every migration bundled with this package through the package's
   * own runner, after the schemas are provisioned and marked, so the ledger `platform.schema_versions`
   * holds them and the migration gate (`Database.awaitMigrations`) passes. Needs a handle created by
   * `createDatabase`; not together with `migrations`. The suite still declares the `tables` and
   * `functions` the bundled set creates, for `tearDown`.
   */
  readonly applyBundledMigrations?: boolean;
  /** Test-only tables created by `setUp` and dropped first by `tearDown`. */
  readonly probeTables?: readonly ProbeTableSpec[];
  /** Schema-qualified tables the migrations create, dropped by `tearDown` in this order. */
  readonly tables?: readonly string[];
  /** Schema-qualified function signatures, `platform.fn()`, dropped by `tearDown` after the tables. */
  readonly functions?: readonly string[];
}

export interface DatabaseTestAdmin {
  /** Name to comment of every approved schema that exists. */
  approvedSchemaState(): Promise<ReadonlyMap<string, string | null>>;
  /** Refuses unless every existing approved schema carries the marker: the database is dedicated. */
  assertDedicated(): Promise<void>;
  /** Provisions the fourteen schemas, marks them, applies the migrations (or the bundled set through the runner), creates the probe tables. */
  setUp(): Promise<void>;
  /** Removes the probe tables, the declared tables and functions, a leftover ledger, then the schemas. */
  tearDown(): Promise<void>;
  /** One read or write in its own transaction, for assertions and fixtures. */
  rows<Row extends QueryRow>(sql: string, params?: readonly QueryParam[]): Promise<Row[]>;
}

const SCHEMA_STATE_SQL = `
  SELECT n.nspname AS name, obj_description(n.oid, 'pg_namespace') AS comment
  FROM pg_catalog.pg_namespace n WHERE n.nspname = ANY($1::text[]) ORDER BY n.nspname`;

function schemaOf(qualified: string, kind: string, pattern: RegExp): string {
  const schema = pattern.exec(qualified)?.[1];
  if (schema === undefined || !isApprovedSchema(schema)) {
    throw new TypeError(
      `createDatabaseTestAdmin: ${kind} "${qualified}" must be <approved schema>.<name>${kind === 'function' ? '()' : ''} in lower case`,
    );
  }
  return schema;
}

function uniqueOrThrow(names: readonly string[], kind: string): void {
  if (new Set(names).size !== names.length) {
    throw new TypeError(`createDatabaseTestAdmin: ${kind} names must be unique`);
  }
}

export function createDatabaseTestAdmin(
  database: Database,
  options: DatabaseTestAdminOptions = {},
): DatabaseTestAdmin {
  const candidate: unknown = database;
  if (
    typeof candidate !== 'object' ||
    candidate === null ||
    typeof (candidate as { transaction?: unknown }).transaction !== 'function'
  ) {
    throw new TypeError('createDatabaseTestAdmin: database must be a Database');
  }
  const migrations = options.migrations ?? [];
  const applyBundled = options.applyBundledMigrations ?? false;
  if (typeof applyBundled !== 'boolean') {
    throw new TypeError('createDatabaseTestAdmin: applyBundledMigrations must be a boolean');
  }
  const internals = applyBundled ? handleInternals(database) : undefined;
  if (applyBundled && internals === undefined) {
    throw new TypeError(
      'createDatabaseTestAdmin: applyBundledMigrations needs a Database created by createDatabase',
    );
  }
  if (applyBundled && migrations.length > 0) {
    throw new TypeError(
      'createDatabaseTestAdmin: applyBundledMigrations and migrations are exclusive; the bundled set already holds every migration',
    );
  }
  const probeTables = options.probeTables ?? [];
  const tables = options.tables ?? [];
  const functions = options.functions ?? [];
  if (!migrations.every((sql) => typeof sql === 'string' && sql.trim() !== '')) {
    throw new TypeError('createDatabaseTestAdmin: migrations must be non-empty SQL strings');
  }
  for (const probe of probeTables) {
    const columns: unknown = probe.columns;
    if (typeof columns !== 'string' || columns.trim() === '') {
      throw new TypeError(`createDatabaseTestAdmin: probe table "${probe.name}" needs columns`);
    }
    schemaOf(probe.name, 'probe table', QUALIFIED_NAME);
  }
  for (const table of tables) schemaOf(table, 'table', QUALIFIED_NAME);
  for (const fn of functions) schemaOf(fn, 'function', QUALIFIED_FUNCTION);
  uniqueOrThrow([...probeTables.map((p) => p.name), ...tables], 'table');
  uniqueOrThrow(functions, 'function');

  const run = (sql: string): Promise<unknown> => database.transaction((tx) => tx.query(sql));

  const approvedSchemaState = async (): Promise<ReadonlyMap<string, string | null>> => {
    const result = await database.transaction((tx) =>
      tx.query<{ name: string; comment: string | null }>(SCHEMA_STATE_SQL, [
        APPROVED_SCHEMAS.map((schema) => schema.name),
      ]),
    );
    return new Map(result.rows.map((row) => [row.name, row.comment]));
  };

  const present = async (sql: string, name: string): Promise<boolean> => {
    const result = await database.transaction((tx) => tx.query<{ present: boolean }>(sql, [name]));
    return result.rows[0]?.present === true;
  };
  const tableExists = (name: string) =>
    present('SELECT to_regclass($1) IS NOT NULL AS present', name);
  const functionExists = (signature: string) =>
    present('SELECT to_regprocedure($1) IS NOT NULL AS present', signature);

  /** The one guard: an approved schema without the marker means this is not the test database. */
  const refuseUnlessDedicated = async (purpose: string): Promise<void> => {
    const unmarked = [...(await approvedSchemaState())]
      .filter(([, comment]) => comment !== TEST_MARKER)
      .map(([name]) => name);
    if (unmarked.length > 0) {
      throw new Error(
        `refusing to ${purpose}: approved schema(s) ${unmarked.join(', ')} exist without the test marker; DATABASE_URL must name a dedicated test database`,
      );
    }
  };

  return {
    approvedSchemaState,
    async assertDedicated() {
      await refuseUnlessDedicated('run');
    },
    async setUp() {
      await refuseUnlessDedicated('set up'); // never mark a schema that is not already ours or new
      await database.provisionSchemas();
      for (const { name } of APPROVED_SCHEMAS) {
        // A utility statement takes no bind parameter; the constant marker contains no quote.
        await run(`COMMENT ON SCHEMA "${name}" IS '${TEST_MARKER}'`);
      }
      if (internals !== undefined) {
        // the runner takes the advisory lock, bootstraps the ledger and applies 0001 onwards, each with its row
        await runMigrations({ driver: internals.driver, log: internals.log, mode: 'apply' });
      }
      for (const sql of migrations) await run(sql);
      for (const probe of probeTables) await run(`CREATE TABLE ${probe.name} (${probe.columns})`);
    },
    async tearDown() {
      await refuseUnlessDedicated('tear down'); // before any drop
      const state = await approvedSchemaState();
      for (const probe of [...probeTables].reverse()) {
        if (await tableExists(probe.name)) {
          await run(`DROP TABLE ${probe.name}`);
        }
      }
      for (const table of tables) {
        if (await tableExists(table)) {
          await run(`DROP TABLE ${table}`); // its triggers go with it
        }
      }
      for (const fn of functions) {
        if (await functionExists(fn)) {
          await run(`DROP FUNCTION ${fn}`);
        }
      }
      if (await tableExists('platform.schema_versions')) {
        await run('DROP TABLE platform.schema_versions');
      }
      for (const name of [...state.keys()].filter(isApprovedSchema).sort()) {
        await run(`DROP SCHEMA "${name}"`); // never CASCADE; every schema was checked first
      }
    },
    async rows<Row extends QueryRow>(sql: string, params: readonly QueryParam[] = []) {
      const result = await database.transaction((tx) => tx.query<Row>(sql, params));
      return [...result.rows];
    },
  };
}
