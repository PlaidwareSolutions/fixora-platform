import { Client, Pool, escapeLiteral } from 'pg';

import { SCHEMA_NAMES, isApprovedSchema } from '../schemas.js';

/**
 * Test-only administration of the dedicated integration-test database (FIX-DATA-001 S-11,
 * extended by FIX-DATA-002 S-17 and FIX-DATA-003 S-12).
 *
 * The safety guard is explicit and deterministic: a schema may be dropped only when it is one of
 * the fourteen approved names AND carries exactly `TEST_MARKER` as its PostgreSQL comment, which
 * only these suites write. Objects inside a schema (the migration ledger, a probe sequence, the
 * FIX-DATA-003 probe tables) are touched only when their schema carries the marker. Nothing is
 * inferred from the database name, `DROP SCHEMA` is never `CASCADE` (a schema holding any other
 * object cannot be dropped), no database is ever created or dropped, and no schema outside the
 * approved set is touched. Never exported from the package.
 */
export const TEST_MARKER =
  'FIX-DATA-001 integration test schema: created by the platform-database test suite; safe to drop';

/**
 * The closed set of FIX-DATA-003 probe tables (approved decision S-12): test-only rows to prove
 * commit and rollback across two approved schemas, the Data Architecture section 11 shape of a
 * domain record plus a platform record. They are created and dropped by this administration
 * inside marked schemas only, never by a migration, and never exist outside the test database.
 */
export const PROBE_TABLES = Object.freeze({
  state: Object.freeze({
    schema: 'service',
    name: 'data003_probe_state',
    columns:
      'id text PRIMARY KEY, state text NOT NULL, version integer NOT NULL DEFAULT 1, payload jsonb',
  }),
  outbox: Object.freeze({
    schema: 'platform',
    name: 'data003_probe_outbox',
    columns: 'id text PRIMARY KEY, state_id text NOT NULL, payload jsonb NOT NULL',
  }),
} as const);

export type ProbeTable = keyof typeof PROBE_TABLES;

const SCHEMA_STATE_SQL = `
  SELECT n.nspname AS name, obj_description(n.oid, 'pg_namespace') AS comment
  FROM pg_catalog.pg_namespace n
  WHERE n.nspname = ANY($1::text[])
  ORDER BY n.nspname`;

const ALL_SCHEMAS_SQL = 'SELECT nspname AS name FROM pg_catalog.pg_namespace ORDER BY nspname';
const LEDGER_PRESENT_SQL = "SELECT to_regclass('platform.schema_versions') IS NOT NULL AS present";
const LEDGER_ROWS_SQL =
  'SELECT version, name, checksum, applied_at::text AS applied_at FROM "platform"."schema_versions" ORDER BY version';
const LOCK_HOLDERS_SQL = `
  SELECT count(*)::int AS holders FROM pg_catalog.pg_locks
  WHERE locktype = 'advisory' AND classid = $1::oid AND objid = $2::oid AND objsubid = 2
    AND database = (SELECT oid FROM pg_catalog.pg_database WHERE datname = current_database())`;
const SEQUENCE_INCREMENT_SQL =
  'SELECT increment_by::int AS increment FROM pg_catalog.pg_sequences WHERE schemaname = $1 AND sequencename = $2';

export interface LedgerSnapshotRow {
  readonly version: number;
  readonly name: string;
  readonly checksum: string;
  readonly applied_at: string;
}

export interface TestAdmin {
  /** Every approved schema that exists, with its comment (`null` when none). */
  approvedSchemaState(): Promise<ReadonlyMap<string, string | null>>;
  /** Every schema name in the database, approved or not. */
  allSchemaNames(): Promise<readonly string[]>;
  /** Stamps the test marker on approved schemas this suite created. */
  markOwned(names: readonly string[]): Promise<void>;
  /** Removes the marker from an approved schema, to prove the refusal paths. */
  unmark(name: string): Promise<void>;
  /** Drops approved schemas that carry the marker; refuses any other, without CASCADE. */
  dropOwned(names: readonly string[]): Promise<void>;
  /** The ledger rows, or `null` when `platform.schema_versions` does not exist. */
  ledgerRows(): Promise<readonly LedgerSnapshotRow[] | null>;
  /** Drops the ledger only when the platform schema carries the marker; refuses otherwise. */
  dropOwnedLedger(): Promise<void>;
  /** Drift set-up: rewrites one ledger checksum. Guarded by the platform marker. */
  setLedgerChecksum(version: number, checksum: string): Promise<void>;
  /** Drift set-up: adds a ledger row. Guarded by the platform marker. */
  insertLedgerRow(version: number, name: string, checksum: string): Promise<void>;
  /** Drift set-up: removes a ledger row. Guarded by the platform marker. */
  deleteLedgerRow(version: number): Promise<void>;
  /** The increment of a sequence, or `null` when it does not exist. */
  sequenceIncrement(schema: string, name: string): Promise<number | null>;
  /** Drops a probe sequence inside a marked approved schema. */
  dropOwnedSequence(schema: string, name: string): Promise<void>;
  /** Creates the FIX-DATA-003 probe tables; each schema must carry the marker. */
  createProbeTables(): Promise<void>;
  /** Drops whichever probe tables exist; refuses when the enclosing schema is unmarked; never CASCADE. */
  dropProbeTables(): Promise<void>;
  /** Whether a probe table exists. */
  probeTableExists(table: ProbeTable): Promise<boolean>;
  /** Every row of a probe table, in `id` order. */
  probeRows(table: ProbeTable): Promise<readonly Record<string, unknown>[]>;
  /** The session's `search_path`, as a separate session sees it. */
  searchPath(): Promise<string>;
  /** Holds the migration advisory lock from a separate session until `releaseAdvisoryLock`. */
  holdAdvisoryLock(keys: readonly [number, number]): Promise<void>;
  releaseAdvisoryLock(): Promise<void>;
  /** How many sessions currently hold the advisory lock with these keys. */
  advisoryLockHolders(keys: readonly [number, number]): Promise<number>;
  currentDatabase(): Promise<string>;
  end(): Promise<void>;
}

function assertApproved(name: string): void {
  if (!isApprovedSchema(name)) {
    throw new Error(
      `refusing to touch schema "${name}": it is not one of the fourteen approved schemas`,
    );
  }
}

export function createTestAdmin(connectionString: string): TestAdmin {
  const pool = new Pool({ connectionString });
  pool.on('error', () => undefined);
  const quote = (name: string): string => `"${name}"`;
  let lockClient: Client | undefined;

  const approvedSchemaState = async (): Promise<ReadonlyMap<string, string | null>> => {
    const result = await pool.query<{ name: string; comment: string | null }>(SCHEMA_STATE_SQL, [
      [...SCHEMA_NAMES],
    ]);
    return new Map(result.rows.map((row) => [row.name, row.comment]));
  };

  /** The guard for anything inside a schema: the schema must exist and carry the marker. */
  const assertMarked = async (name: string, purpose: string): Promise<void> => {
    assertApproved(name);
    const comment = (await approvedSchemaState()).get(name);
    if (comment !== TEST_MARKER) {
      throw new Error(
        `refusing to ${purpose}: schema "${name}" does not carry the FIX-DATA-001 test marker; DATABASE_URL must name a dedicated test database`,
      );
    }
  };

  const ledgerPresent = async (): Promise<boolean> => {
    const result = await pool.query<{ present: boolean }>(LEDGER_PRESENT_SQL);
    return result.rows[0]?.present === true;
  };

  /** Whether a probe table exists; the names come from the closed `PROBE_TABLES` set only. */
  const probePresent = async (schema: string, name: string): Promise<boolean> => {
    const result = await pool.query<{ present: boolean }>(
      'SELECT to_regclass($1) IS NOT NULL AS present',
      [`${quote(schema)}.${quote(name)}`],
    );
    return result.rows[0]?.present === true;
  };

  return {
    approvedSchemaState,
    async allSchemaNames() {
      const result = await pool.query<{ name: string }>(ALL_SCHEMAS_SQL);
      return result.rows.map((row) => row.name);
    },
    async markOwned(names) {
      for (const name of names) {
        assertApproved(name);
        // A utility statement takes no bind parameter; the constant marker is escaped as a literal.
        await pool.query(`COMMENT ON SCHEMA ${quote(name)} IS ${escapeLiteral(TEST_MARKER)}`);
      }
    },
    async unmark(name) {
      assertApproved(name);
      await pool.query(`COMMENT ON SCHEMA ${quote(name)} IS NULL`);
    },
    async dropOwned(names) {
      const state = await approvedSchemaState();
      for (const name of names) {
        assertApproved(name);
        const comment = state.get(name);
        if (comment === undefined) continue; // absent: nothing to drop
        if (comment !== TEST_MARKER) {
          throw new Error(
            `refusing to drop schema "${name}": it does not carry the FIX-DATA-001 test marker; DATABASE_URL must name a dedicated test database`,
          );
        }
        await pool.query(`DROP SCHEMA ${quote(name)}`); // never CASCADE
      }
    },
    async ledgerRows() {
      if (!(await ledgerPresent())) return null;
      const result = await pool.query<LedgerSnapshotRow>(LEDGER_ROWS_SQL);
      return result.rows.map((row) => ({ ...row }));
    },
    async dropOwnedLedger() {
      if (!(await ledgerPresent())) return;
      await assertMarked('platform', 'drop the migration ledger platform.schema_versions');
      await pool.query('DROP TABLE "platform"."schema_versions"');
    },
    async setLedgerChecksum(version, checksum) {
      await assertMarked('platform', 'edit the migration ledger');
      await pool.query('UPDATE "platform"."schema_versions" SET checksum = $2 WHERE version = $1', [
        version,
        checksum,
      ]);
    },
    async insertLedgerRow(version, name, checksum) {
      await assertMarked('platform', 'edit the migration ledger');
      await pool.query(
        'INSERT INTO "platform"."schema_versions" (version, name, checksum) VALUES ($1, $2, $3)',
        [version, name, checksum],
      );
    },
    async deleteLedgerRow(version) {
      await assertMarked('platform', 'edit the migration ledger');
      await pool.query('DELETE FROM "platform"."schema_versions" WHERE version = $1', [version]);
    },
    async sequenceIncrement(schema, name) {
      const result = await pool.query<{ increment: number }>(SEQUENCE_INCREMENT_SQL, [
        schema,
        name,
      ]);
      return result.rows[0]?.increment ?? null;
    },
    async dropOwnedSequence(schema, name) {
      await assertMarked(schema, `drop the probe sequence ${schema}.${name}`);
      if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new Error(`"${name}" is not a plain identifier`);
      await pool.query(`DROP SEQUENCE IF EXISTS ${quote(schema)}.${quote(name)}`);
    },
    async createProbeTables() {
      for (const table of Object.values(PROBE_TABLES)) {
        await assertMarked(table.schema, `create the probe table ${table.schema}.${table.name}`);
        await pool.query(
          `CREATE TABLE IF NOT EXISTS ${quote(table.schema)}.${quote(table.name)} (${table.columns})`,
        );
      }
    },
    async dropProbeTables() {
      for (const table of Object.values(PROBE_TABLES)) {
        if (!(await probePresent(table.schema, table.name))) continue;
        await assertMarked(table.schema, `drop the probe table ${table.schema}.${table.name}`);
        await pool.query(`DROP TABLE ${quote(table.schema)}.${quote(table.name)}`); // never CASCADE
      }
    },
    async probeTableExists(table) {
      const { schema, name } = PROBE_TABLES[table];
      return probePresent(schema, name);
    },
    async probeRows(table) {
      const { schema, name } = PROBE_TABLES[table];
      const result = await pool.query<Record<string, unknown>>(
        `SELECT * FROM ${quote(schema)}.${quote(name)} ORDER BY id`,
      );
      return result.rows.map((row) => ({ ...row }));
    },
    async searchPath() {
      const result = await pool.query<{ search_path: string }>('SHOW search_path');
      return result.rows[0]?.search_path ?? '';
    },
    async holdAdvisoryLock(keys) {
      if (lockClient !== undefined)
        throw new Error('the test admin already holds the advisory lock');
      const client = new Client({ connectionString });
      await client.connect();
      const result = await client.query<{ locked: boolean }>(
        'SELECT pg_try_advisory_lock($1, $2) AS locked',
        [...keys],
      );
      if (result.rows[0]?.locked !== true) {
        await client.end();
        throw new Error(
          'the test admin could not take the advisory lock: another session holds it',
        );
      }
      lockClient = client;
    },
    async releaseAdvisoryLock() {
      if (lockClient === undefined) return;
      const client = lockClient;
      lockClient = undefined;
      await client.end(); // ending the session releases every session-level advisory lock
    },
    async advisoryLockHolders(keys) {
      const result = await pool.query<{ holders: number }>(LOCK_HOLDERS_SQL, [
        String(keys[0] >>> 0),
        String(keys[1] >>> 0),
      ]);
      return result.rows[0]?.holders ?? 0;
    },
    async currentDatabase() {
      const result = await pool.query<{ current_database: string }>('SELECT current_database()');
      return result.rows[0]?.current_database ?? '';
    },
    async end() {
      await lockClient?.end();
      lockClient = undefined;
      await pool.end();
    },
  };
}
