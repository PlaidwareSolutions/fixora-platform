import { SecretValue } from '@fixora/platform-config';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { databaseSection } from './config.js';
import { type Database, createDatabase } from './database.js';
import {
  type DatabaseTestAdmin,
  assertSingleDomainWrites,
  createDatabaseTestAdmin,
  recordTransactionWrites,
} from './testing.js';

/**
 * Real PostgreSQL proof of the ADR-0011 T1 helper (FIX-ID-002 D15) against the dedicated test
 * database named by `DATABASE_URL`, under the shared marker guard: `recordTransactionWrites` reads
 * the tables a transaction wrote from `pg_stat_xact_user_tables` before it commits, rows a trigger
 * writes included, records nothing for a transaction that rolled back, and `assertSingleDomainWrites`
 * accepts one domain schema plus the platform rows and refuses two. Run on PostgreSQL 16 (CI) and
 * 18 (Railway). Fails closed without the variable; nothing is skipped.
 */
const UNSET =
  'DATABASE_URL must name the dedicated integration-test database (postgres://...); the integration suite fails closed without it';

function testDatabaseUrl(): string {
  const raw = process.env.DATABASE_URL;
  if (raw === undefined || raw === '') throw new Error(UNSET);
  const outcome = databaseSection.fields.DATABASE_URL.spec.parse(raw);
  if (!outcome.ok) throw new Error(`DATABASE_URL ${outcome.reason}; ${UNSET}`);
  return outcome.value;
}

const identity = {
  service_name: 'fixora-api',
  service_version: 'test',
  environment: 'development',
} as const;

const OPERATIONS = 'operations.id002_t1_probe';
const COMMERCE = 'commerce.id002_t1_probe';
const AUDIT = 'platform.id002_t1_audit_probe';

describe('recordTransactionWrites against a real PostgreSQL (ADR-0011 T1)', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;

  beforeAll(async () => {
    database = createDatabase({
      lockWaitMs: 'none',
      config: { DATABASE_URL: new SecretValue(testDatabaseUrl()) },
      logger: createLogger({ identity, sink: createMemorySink() }),
    });
    admin = createDatabaseTestAdmin(database, {
      probeTables: [
        { name: OPERATIONS, columns: 'id integer PRIMARY KEY, note text' },
        { name: COMMERCE, columns: 'id integer PRIMARY KEY, note text' },
        { name: AUDIT, columns: 'id integer PRIMARY KEY' },
      ],
    });
    await admin.assertDedicated();
    await admin.tearDown();
    await admin.setUp();
  });

  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  const recorder = (): ReturnType<typeof recordTransactionWrites> => {
    if (database === undefined) throw new Error('the database is not open');
    return recordTransactionWrites(database);
  };

  test('inserts, updates and deletes are recorded per transaction, a read-only one records nothing written', async () => {
    const recording = recorder();
    await recording.transaction(async (tx) => {
      await tx.query(`INSERT INTO ${OPERATIONS} (id, note) VALUES (1, 'a'), (2, 'b')`);
    });
    await recording.transaction(async (tx) => {
      await tx.query(`UPDATE ${OPERATIONS} SET note = 'c' WHERE id = 1`);
    });
    await recording.transaction(async (tx) => {
      await tx.query(`DELETE FROM ${OPERATIONS} WHERE id = 2`);
    });
    const read = await recording.transaction(async (tx) => {
      const result = await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${OPERATIONS}`);
      return result.rows[0]?.n;
    });
    expect(read).toBe(1);
    expect(recording.writes).toEqual([
      { tables: [OPERATIONS], schemas: ['operations'] },
      { tables: [OPERATIONS], schemas: ['operations'] },
      { tables: [OPERATIONS], schemas: ['operations'] },
      { tables: [], schemas: [] },
    ]);
    assertSingleDomainWrites(recording.writes, { domain: 'operations' });
  });

  test('a row a trigger writes in another schema is recorded, so two domains are refused', async () => {
    const recording = recorder();
    await recording.transaction(async (tx) => {
      // a session-local trigger, created and dropped inside the recorded transaction
      await tx.query(
        `CREATE FUNCTION pg_temp.id002_t1_copy() RETURNS trigger LANGUAGE plpgsql AS $$
         BEGIN INSERT INTO ${COMMERCE} (id, note) VALUES (NEW.id, NEW.note); RETURN NEW; END; $$`,
      );
      await tx.query(
        `CREATE TRIGGER id002_t1_copy AFTER INSERT ON ${OPERATIONS} FOR EACH ROW EXECUTE FUNCTION pg_temp.id002_t1_copy()`,
      );
      await tx.query(`INSERT INTO ${OPERATIONS} (id, note) VALUES (10, 'trigger')`);
      await tx.query(`DROP TRIGGER id002_t1_copy ON ${OPERATIONS}`);
      await tx.query('DROP FUNCTION pg_temp.id002_t1_copy()');
    });
    expect(recording.writes).toEqual([
      { tables: [COMMERCE, OPERATIONS], schemas: ['commerce', 'operations'] },
    ]);
    expect(() => {
      assertSingleDomainWrites(recording.writes);
    }).toThrow(/wrote 2 domain schemas \(commerce, operations\)/);
  });

  test('a transaction that rolls back records nothing; the platform rows T1 allows pass, any other platform table does not', async () => {
    const recording = recorder();
    await expect(
      recording.transaction(async (tx) => {
        await tx.query(`INSERT INTO ${COMMERCE} (id, note) VALUES (20, 'rolled back')`);
        throw new Error('fixture: roll back');
      }),
    ).rejects.toThrow('fixture: roll back');
    expect(recording.writes).toEqual([]);
    await recording.transaction(async (tx) => {
      await tx.query(`INSERT INTO ${COMMERCE} (id, note) VALUES (21, 'kept')`);
      await tx.query(`INSERT INTO ${AUDIT} (id) VALUES (1)`);
    });
    expect(recording.writes).toEqual([
      { tables: [COMMERCE, AUDIT], schemas: ['commerce', 'platform'] },
    ]);
    expect(() => {
      assertSingleDomainWrites(recording.writes);
    }).toThrow(
      /platform tables outside audit, outbox and idempotency: platform\.id002_t1_audit_probe/,
    );
    recording.clearWrites();
    expect(recording.writes).toEqual([]);
  });
});
