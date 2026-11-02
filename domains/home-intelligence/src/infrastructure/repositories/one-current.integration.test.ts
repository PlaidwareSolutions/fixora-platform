import type { Database, Transaction } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import type { PropertyAggregate } from '../../domain/aggregates/property.js';
import { disputeFact, recordFact } from '../../domain/state-machines/fact-operations.js';
import { createProperty } from '../../domain/state-machines/property-operations.js';
import {
  appRejection,
  connectTestDatabase,
  constraintOf,
  contend,
  factInput,
  newId,
  populatedState,
  sqlstateOf,
  userActor,
} from './home.test-support.js';
import { LOCK_PROPERTY_SQL, propertyRepository as repository } from './property-repository.js';

/**
 * FIX-HOME-003 AC-08 against a real PostgreSQL (decision D5): at most one current fact per subject
 * and attribute, `DISPUTED` counting as current. The domain refuses a second one
 * (`HOME_FACT_CURRENT_EXISTS`); the unique partial index `facts_one_current_key` refuses one that
 * reaches storage, through the repository or a direct insert; of two saves at one version adding
 * one each, exactly one commits (`VERSION_CONFLICT`); of two direct transactions inserting one
 * each, exactly one commits and the other fails on the index.
 */

const T1 = new Date('2026-10-15T09:00:00.000Z');
const user = userActor();
const assertion = { sourceType: 'USER_PROVIDED', observedAt: T1 } as const;

/** A provenance row and a current `REPORTED` property fact for `attribute`, written directly. */
async function insertDirect(tx: Transaction, propertyId: string, attribute: string) {
  const id = newId();
  await tx.query(
    `INSERT INTO home.fact_provenance (fact_id, property_id, source_type, observed_at,
       recorded_at, status, created_by_type, created_by_id)
     VALUES ($1, $2, 'USER_PROVIDED', now(), now(), 'REPORTED', 'user', $3)`,
    [id, propertyId, newId()],
  );
  await tx.query(
    `INSERT INTO home.facts (id, property_id, subject_type, attribute, value, status)
     VALUES ($1, $2, 'property', $3, '"direct"'::jsonb, 'REPORTED')`,
    [id, propertyId, attribute],
  );
  return id;
}

const FACTS_INSERT = /^\s*INSERT INTO home\.facts /;

describe('FIX-HOME-003 AC-08: one current fact per subject and attribute', () => {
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
  const populated = async (): Promise<PropertyAggregate> => {
    const { state } = createProperty({ id: newId(), householdId: newId() }, user);
    const created = await inTx((tx) => repository.createProperty(tx, state));
    return inTx((tx) => repository.saveProperty(tx, populatedState(created).next));
  };
  const roofOf = (aggregate: PropertyAggregate) => {
    const roof = aggregate.facts.find((item) => item.attribute === 'roof_material');
    if (roof === undefined) throw new Error('fixture');
    return roof;
  };
  const disputed = async (): Promise<PropertyAggregate> => {
    const stored = await populated();
    return inTx((tx) =>
      repository.saveProperty(
        tx,
        disputeFact(stored, { factId: roofOf(stored).id, disputedAt: T1 }, user).state,
      ),
    );
  };
  /** The current facts of `attribute` of the property, read back (ordered by id, bytewise). */
  const currentOf = async (propertyId: string, attribute: string) =>
    (
      await inTx((tx) =>
        tx.query<{ id: string; status: string }>(
          `SELECT id, status FROM home.facts
           WHERE property_id = $1 AND attribute = $2 AND status <> 'SUPERSEDED'
           ORDER BY id::text COLLATE "C"`,
          [propertyId, attribute],
        ),
      )
    ).rows;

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
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  test('the domain refuses a second current fact, the first REPORTED or DISPUTED', async () => {
    for (const stored of [await populated(), await disputed()]) {
      expect(['REPORTED', 'DISPUTED']).toContain(roofOf(stored).status);
      expect(() =>
        recordFact(
          stored,
          {
            factId: newId(),
            subject: { type: 'property' },
            attribute: 'roof_material',
            value: 'metal',
            assertion,
          },
          user,
        ),
      ).toThrow(expect.objectContaining({ code: 'HOME_FACT_CURRENT_EXISTS' }));
    }
  });

  test('a hand-built second current fact reaches the index through the repository: facts_one_current_key, nothing written', async () => {
    for (const stored of [await populated(), await disputed()]) {
      const second = factInput({
        subject: { type: 'property' },
        attribute: 'roof_material',
        value: 'metal',
      });
      const error = await appRejection(
        inTx((tx) => repository.saveProperty(tx, { ...stored, facts: [...stored.facts, second] })),
      );
      expect(error.code).toBe('HOME_WRITE_REJECTED');
      expect(constraintOf(error)).toBe('facts_one_current_key');
      expect(await load(stored.property.id)).toEqual(stored);
    }
  });

  test('a direct insert of a second current fact is refused by facts_one_current_key, also while the first is DISPUTED', async () => {
    for (const stored of [await populated(), await disputed()]) {
      const error = await appRejection(
        inTx((tx) => insertDirect(tx, stored.property.id, 'roof_material')),
      );
      expect(constraintOf(error)).toBe('facts_one_current_key');
      expect(sqlstateOf(error)).toBe('23505');
      expect(await currentOf(stored.property.id, 'roof_material')).toEqual([
        { id: roofOf(stored).id, status: roofOf(stored).status },
      ]);
    }
  });

  test('two saves at one version, each adding the fact: one commits, the other VERSION_CONFLICT', async () => {
    const stored = await populated();
    const add = (value: string) => (tx: Transaction) =>
      repository.saveProperty(
        tx,
        recordFact(
          stored,
          {
            factId: newId(),
            subject: { type: 'property' },
            attribute: 'stories',
            value,
            assertion,
          },
          user,
        ).state,
      );
    const [first, second] = await contend(db(), add('two'), add('three'), (sql) => {
      return sql === LOCK_PROPERTY_SQL;
    });
    if (!first.ok) throw first.error;
    expect(second.ok).toBe(false);
    if (second.ok) throw new Error('both committed');
    expect(second.error).toMatchObject({ code: 'VERSION_CONFLICT' });
    const current = await currentOf(stored.property.id, 'stories');
    expect(current).toHaveLength(1);
    expect(first.value.facts.find((item) => item.attribute === 'stories')?.id).toBe(current[0]?.id);
  });

  test('two direct transactions inserting the fact: one commits, the other fails on facts_one_current_key', async () => {
    const stored = await populated();
    const propertyId = stored.property.id;
    const [first, second] = await contend(
      db(),
      (tx) => insertDirect(tx, propertyId, 'stories'),
      (tx) => insertDirect(tx, propertyId, 'stories'),
      (sql) => FACTS_INSERT.test(sql),
    );
    if (!first.ok) throw first.error;
    expect(second.ok).toBe(false);
    if (second.ok) throw new Error('both committed');
    expect(constraintOf(second.error)).toBe('facts_one_current_key');
    expect(await currentOf(propertyId, 'stories')).toEqual([
      { id: first.value, status: 'REPORTED' },
    ]);
  });
});
