import { SecretValue } from '@fixora/platform-config';
import { type Database, type Transaction, createDatabase } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import type { PropertyAggregate } from '../../domain/aggregates/property.js';
import {
  FIXTURE_ADDRESS,
  FIXTURE_MODEL,
  FIXTURE_SERIAL,
  FIXTURE_VALUE,
  appRejection,
  connectTestDatabase,
  constraintOf,
  factInput,
  newId,
  populatedState,
} from './home.test-support.js';
import { propertyRepository as repository } from './property-repository.js';

/**
 * AC-10 against a real PostgreSQL (FIX-HOME-001 decisions D10 and D12; plan section 1.5): when the
 * database is unavailable during a save, the caller gets `DATABASE_UNAVAILABLE` and nothing is
 * committed; a constraint violation forced after the version update rolls the whole save back. No
 * log record of either handle carries an address line, a model or serial number, or a fact value.
 * A connection lost at each later statement of a save is the unit suite's fake-transaction case:
 * terminating a backend mid-transaction is not used, because the pg driver raises an uncaught
 * error event for it (open item OI-3).
 */

const NOT_A_REAL_PASSWORD = 'not-a-real-password';
const NEEDLES = [FIXTURE_ADDRESS.line1, FIXTURE_SERIAL, FIXTURE_MODEL, FIXTURE_VALUE];

describe('FIX-HOME-001 AC-10: a failed save commits nothing and logs nothing sensitive', () => {
  const sink = createMemorySink();
  const downSink = createMemorySink();
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> => db().transaction(work);
  const load = async (id: string): Promise<PropertyAggregate> => {
    const aggregate = await inTx((tx) => repository.loadProperty(tx, id));
    if (aggregate === undefined) throw new Error('property not found');
    return aggregate;
  };
  const create = () =>
    inTx((tx) => repository.createProperty(tx, { householdId: newId(), status: 'DRAFT' }));

  beforeAll(async () => {
    database = connectTestDatabase(sink);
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
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  test('AC-10: a save through an unreachable database is DATABASE_UNAVAILABLE and the stored property is unchanged', async () => {
    const created = await create();
    const down = createDatabase({
      config: {
        DATABASE_URL: new SecretValue(`postgres://nobody:${NOT_A_REAL_PASSWORD}@127.0.0.1:1/none`),
      },
      logger: createLogger({
        identity: {
          service_name: 'fixora-api',
          service_version: 'test',
          environment: 'development',
        },
        sink: downSink,
      }),
    });
    try {
      const error = await appRejection(
        down.transaction((tx) => repository.saveProperty(tx, populatedState(created).next)),
      );
      expect(error.code).toBe('DATABASE_UNAVAILABLE');
      expect(error.retryable).toBe(true);
    } finally {
      await down.close();
    }
    expect(await load(created.property.id)).toEqual(created);
  });

  test('AC-10: a constraint violation forced after the version update rolls the whole save back', async () => {
    const created = await create();
    const other = await create();
    const otherFact = factInput({ subject: { type: 'property' }, attribute: 'stories', value: 1 });
    await inTx((tx) => repository.saveProperty(tx, { ...other, facts: [otherFact] }));
    const { next } = populatedState(created);
    // the last statement of the save is refused: a supersession of another property's fact
    const refused = factInput({
      subject: { type: 'property' },
      attribute: 'stories',
      value: 2,
      provenance: { supersedesFactId: otherFact.id },
    });
    const error = await appRejection(
      inTx((tx) => repository.saveProperty(tx, { ...next, facts: [...next.facts, refused] })),
    );
    expect(error.code).toBe('HOME_WRITE_REJECTED');
    expect(constraintOf(error)).toBe('fact_provenance_supersedes_fact_id_property_id_fkey');
    const stored = await load(created.property.id);
    expect(stored).toEqual(created);
    expect(stored.property.version).toBe(1);
    const rows = await admin?.rows<{ n: string }>(
      `SELECT (SELECT count(*) FROM home.property_addresses WHERE property_id = $1)
            + (SELECT count(*) FROM home.property_systems WHERE property_id = $1)
            + (SELECT count(*) FROM home.equipment WHERE property_id = $1)
            + (SELECT count(*) FROM home.fact_provenance WHERE property_id = $1)
            + (SELECT count(*) FROM home.facts WHERE property_id = $1)
            + (SELECT count(*) FROM home.equipment_identifiers WHERE property_id = $1) AS n`,
      [created.property.id],
    );
    expect(rows?.[0]?.n).toBe('0');
  });

  test('AC-10: a successful save, then a failed one: the error carries no address, serial or value', async () => {
    const created = await create();
    const { next } = populatedState(created);
    const saved = await inTx((tx) => repository.saveProperty(tx, next));
    const error = await appRejection(inTx((tx) => repository.saveProperty(tx, next))); // stale
    expect(error.code).toBe('VERSION_CONFLICT');
    expect(JSON.stringify(error)).not.toMatch(new RegExp(NEEDLES.join('|')));
    expect(await load(created.property.id)).toEqual(saved);
  });

  test('AC-10: no log record of either handle carries an address line, a serial or model number, or a fact value', () => {
    const records = [...sink.records, ...downSink.records];
    const transactions = records.filter((record) => record.operation === 'database.transaction');
    expect(transactions.length).toBeGreaterThan(5);
    expect(transactions.map((record) => record.result)).toEqual(
      expect.arrayContaining(['committed', 'failed']),
    );
    const text = JSON.stringify(records);
    for (const needle of [...NEEDLES, 'INSERT INTO', 'home.', '127.0.0.1:1']) {
      expect(text).not.toContain(needle);
    }
  });
});
