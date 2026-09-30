import { Pool, escapeLiteral } from 'pg';

import { SCHEMA_NAMES, isApprovedSchema } from '../schemas.js';

/**
 * Test-only administration of the dedicated integration-test database (FIX-DATA-001 S-11).
 *
 * The safety guard is explicit and deterministic: a schema may be dropped only when it is one of
 * the fourteen approved names AND carries exactly `TEST_MARKER` as its PostgreSQL comment, which
 * only this suite writes. Nothing is inferred from the database name, `DROP SCHEMA` is never
 * `CASCADE` (a schema holding any object cannot be dropped), no database is ever created or
 * dropped, and no schema outside the approved set is touched. Never exported from the package.
 */
export const TEST_MARKER =
  'FIX-DATA-001 integration test schema: created by the platform-database test suite; safe to drop';

const SCHEMA_STATE_SQL = `
  SELECT n.nspname AS name, obj_description(n.oid, 'pg_namespace') AS comment
  FROM pg_catalog.pg_namespace n
  WHERE n.nspname = ANY($1::text[])
  ORDER BY n.nspname`;

const ALL_SCHEMAS_SQL = 'SELECT nspname AS name FROM pg_catalog.pg_namespace ORDER BY nspname';

export interface TestAdmin {
  /** Every approved schema that exists, with its comment (`null` when none). */
  approvedSchemaState(): Promise<ReadonlyMap<string, string | null>>;
  /** Every schema name in the database, approved or not. */
  allSchemaNames(): Promise<readonly string[]>;
  /** Stamps the test marker on approved schemas this suite created. */
  markOwned(names: readonly string[]): Promise<void>;
  /** Drops approved schemas that carry the marker; refuses any other, without CASCADE. */
  dropOwned(names: readonly string[]): Promise<void>;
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

  const approvedSchemaState = async (): Promise<ReadonlyMap<string, string | null>> => {
    const result = await pool.query<{ name: string; comment: string | null }>(SCHEMA_STATE_SQL, [
      [...SCHEMA_NAMES],
    ]);
    return new Map(result.rows.map((row) => [row.name, row.comment]));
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
    async currentDatabase() {
      const result = await pool.query<{ current_database: string }>('SELECT current_database()');
      return result.rows[0]?.current_database ?? '';
    },
    async end() {
      await pool.end();
    },
  };
}
