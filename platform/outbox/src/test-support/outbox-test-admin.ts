import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
  APPROVED_SCHEMAS,
  type Database,
  type QueryRow,
  isApprovedSchema,
} from '@fixora/platform-database';

/**
 * Test-only administration of the dedicated integration-test database for the FIX-EVT-002 suite,
 * following the FIX-SEC-003 pattern. It uses only the public transaction API of
 * `@fixora/platform-database` (no driver import) and the same guard as the database and audit
 * suites: a schema, and anything inside it, is touched only when it is one of the fourteen approved
 * schemas and carries exactly `TEST_MARKER` as its comment. Nothing is ever dropped with `CASCADE`,
 * no database is created or dropped, and every object the suite creates is removed again, so the
 * other suites sharing the database find it as they expect (finding OB-14). Never exported from the
 * package.
 */
export const TEST_MARKER =
  'FIX-DATA-001 integration test schema: created by the platform-database test suite; safe to drop';

/** The test-only probe table standing in for an owning domain's state, in a marked schema. */
export const PROBE_TABLE = 'identity.evt002_probe_state';

/** Migration 0003 of `@fixora/platform-database`, the production definition of the outbox table. */
export function outboxMigrationSql(): string {
  const file = fileURLToPath(
    new URL('../../../database/migrations/0003_outbox-events.sql', import.meta.url),
  );
  return readFileSync(file, 'utf8');
}

const SCHEMA_STATE_SQL = `
  SELECT n.nspname AS name, obj_description(n.oid, 'pg_namespace') AS comment
  FROM pg_catalog.pg_namespace n WHERE n.nspname = ANY($1::text[]) ORDER BY n.nspname`;

export interface OutboxTestAdmin {
  /** Refuses unless every existing approved schema carries the marker. */
  assertDedicated(): Promise<void>;
  /** Creates the fourteen schemas, marks them, applies migration 0003 and creates the probe table. */
  setUp(): Promise<void>;
  /** Removes the probe table, the outbox table and function, a leftover ledger, then the schemas. */
  tearDown(): Promise<void>;
  rows<Row extends QueryRow>(sql: string, params?: readonly (string | number)[]): Promise<Row[]>;
}

export function createOutboxTestAdmin(database: Database): OutboxTestAdmin {
  const run = (sql: string): Promise<unknown> => database.transaction((tx) => tx.query(sql));

  const approvedSchemaState = async (): Promise<ReadonlyMap<string, string | null>> => {
    const rows = await database.transaction((tx) =>
      tx.query<{ name: string; comment: string | null }>(SCHEMA_STATE_SQL, [
        APPROVED_SCHEMAS.map((schema) => schema.name),
      ]),
    );
    return new Map(rows.rows.map((row) => [row.name, row.comment]));
  };

  const present = async (sql: string, name: string): Promise<boolean> => {
    const result = await database.transaction((tx) => tx.query<{ present: boolean }>(sql, [name]));
    return result.rows[0]?.present === true;
  };
  const tableExists = (name: string) =>
    present('SELECT to_regclass($1) IS NOT NULL AS present', name);
  const functionExists = (name: string) =>
    present('SELECT to_regprocedure($1) IS NOT NULL AS present', name);

  const assertMarked = async (schema: string, purpose: string): Promise<void> => {
    if ((await approvedSchemaState()).get(schema) !== TEST_MARKER) {
      throw new Error(
        `refusing to ${purpose}: schema "${schema}" does not carry the test marker; DATABASE_URL must name a dedicated test database`,
      );
    }
  };

  return {
    async assertDedicated() {
      const unmarked = [...(await approvedSchemaState())]
        .filter(([, comment]) => comment !== TEST_MARKER)
        .map(([name]) => name);
      if (unmarked.length > 0) {
        throw new Error(
          `refusing to run: approved schema(s) ${unmarked.join(', ')} exist without the test marker; DATABASE_URL must name a dedicated test database`,
        );
      }
    },
    async setUp() {
      await database.provisionSchemas();
      for (const { name } of APPROVED_SCHEMAS) {
        // A utility statement takes no bind parameter; the constant marker contains no quote.
        await run(`COMMENT ON SCHEMA "${name}" IS '${TEST_MARKER}'`);
      }
      await run(outboxMigrationSql());
      await run(`CREATE TABLE ${PROBE_TABLE} (id text PRIMARY KEY, state text NOT NULL)`);
    },
    async tearDown() {
      if (await tableExists(PROBE_TABLE)) {
        await assertMarked('identity', 'drop the probe table');
        await run(`DROP TABLE ${PROBE_TABLE}`);
      }
      if (await tableExists('platform.outbox_events')) {
        await assertMarked('platform', 'drop platform.outbox_events');
        await run('DROP TABLE platform.outbox_events'); // its indexes and trigger go with it
      }
      if (await functionExists('platform.outbox_events_event_immutable()')) {
        await assertMarked('platform', 'drop platform.outbox_events_event_immutable()');
        await run('DROP FUNCTION platform.outbox_events_event_immutable()');
      }
      if (await tableExists('platform.schema_versions')) {
        await assertMarked('platform', 'drop a leftover migration ledger');
        await run('DROP TABLE platform.schema_versions');
      }
      for (const [name, comment] of await approvedSchemaState()) {
        if (!isApprovedSchema(name)) continue;
        if (comment !== TEST_MARKER) {
          throw new Error(`refusing to drop schema "${name}": it does not carry the test marker`);
        }
        await run(`DROP SCHEMA "${name}"`); // never CASCADE
      }
    },
    async rows<Row extends QueryRow>(sql: string, params: readonly (string | number)[] = []) {
      const result = await database.transaction((tx) => tx.query<Row>(sql, params));
      return [...result.rows];
    },
  };
}
