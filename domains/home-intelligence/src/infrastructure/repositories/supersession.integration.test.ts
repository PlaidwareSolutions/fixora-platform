import type { Database, Transaction } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import type { Fact, PropertyAggregate } from '../../domain/aggregates/property.js';
import {
  appRejection,
  connectTestDatabase,
  constraintOf,
  factInput,
  newId,
  populatedState,
} from './home.test-support.js';
import { propertyRepository as repository } from './property-repository.js';

/**
 * AC-06 against a real PostgreSQL (FIX-HOME-001 decision D1): a fact supersedes only a fact of the
 * same property, refused by the repository (`HOME_FACT_NOT_FOUND`, FIX-HOME-003 D11) and by the
 * composite self-reference of `home.fact_provenance` otherwise; a valid supersession stores, and the
 * superseded fact and its provenance stay readable as history. Since FIX-HOME-003 a successor
 * supersedes only a stored fact, so a chain is built over two saves.
 */

describe('FIX-HOME-001 AC-06: supersession stays inside one property', () => {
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
    const created = await inTx((tx) => repository.createProperty(tx, { householdId: newId() }));
    return inTx((tx) => repository.saveProperty(tx, populatedState(created).next));
  };
  const roof = (aggregate: PropertyAggregate): Fact => {
    const fact = aggregate.facts.find((item) => item.attribute === 'roof_material');
    if (fact === undefined) throw new Error('fixture');
    return fact;
  };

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

  test('AC-06: a fact superseding a fact of another property is refused and nothing is written', async () => {
    const a = await populated();
    const b = await populated();
    const crossing = factInput({
      subject: { type: 'property' },
      attribute: 'roof_material',
      value: 'metal',
      provenance: { supersedesFactId: roof(b).id },
    });
    const error = await appRejection(
      inTx((tx) => repository.saveProperty(tx, { ...a, facts: [...a.facts, crossing] })),
    );
    // FIX-HOME-003 D11: the repository refuses it first; the foreign key is the next test's
    expect(error.code).toBe('HOME_FACT_NOT_FOUND');
    expect(await load(a.property.id)).toEqual(a);
    expect(await load(b.property.id)).toEqual(b);
  });

  test('AC-06: a direct provenance insert superseding another property fact, or an unknown fact, is refused', async () => {
    const a = await populated();
    const b = await populated();
    for (const target of [roof(b).id, newId()]) {
      const error = await appRejection(
        inTx((tx) =>
          tx.query(
            `INSERT INTO home.fact_provenance (fact_id, property_id, source_type, observed_at,
               recorded_at, status, created_by_type, created_by_id, supersedes_fact_id)
             VALUES ($1, $2, 'USER_PROVIDED', now(), now(), 'REPORTED', 'user', $3, $4)`,
            [newId(), a.property.id, newId(), target],
          ),
        ),
      );
      expect(constraintOf(error)).toBe('fact_provenance_supersedes_fact_id_property_id_fkey');
    }
  });

  test('AC-06: a valid supersession stores; the superseded fact stays readable with its provenance', async () => {
    const a = await populated();
    const old = roof(a);
    const replacement = factInput({
      subject: { type: 'property' },
      attribute: 'roof_material',
      value: 'composition_shingle',
      provenance: { supersedesFactId: old.id },
    });
    const saved = await inTx((tx) =>
      repository.saveProperty(tx, {
        ...a,
        facts: [
          ...a.facts.map((fact) =>
            fact.id === old.id ? { ...fact, status: 'SUPERSEDED' as const } : fact,
          ),
          replacement,
        ],
      }),
    );
    const stored = saved.facts.find((fact) => fact.id === old.id);
    expect(stored?.status).toBe('SUPERSEDED');
    expect(stored?.value).toBe(old.value);
    expect(stored?.provenance).toEqual(old.provenance);
    const newer = saved.facts.find((fact) => fact.id === replacement.id);
    expect(newer?.provenance.supersedesFactId).toBe(old.id);

    const current = await inTx((tx) =>
      repository.listFacts(tx, a.property.id, { scope: 'current' }),
    );
    const all = await inTx((tx) => repository.listFacts(tx, a.property.id, { scope: 'all' }));
    expect(current.map((fact) => fact.id)).toContain(replacement.id);
    expect(current.map((fact) => fact.id)).not.toContain(old.id);
    const history = all.find((fact) => fact.id === old.id);
    expect(history?.status).toBe('SUPERSEDED');
    expect(history?.value).toBe(old.value);
    expect(history?.provenance).toEqual(old.provenance);
    expect(all).toHaveLength(current.length + 1);
  });

  test('a chain of supersessions stores over two saves; a new fact superseding another new fact is HOME_FACT_NOT_FOUND', async () => {
    const a = await populated();
    const old = roof(a);
    const first = factInput({
      subject: { type: 'property' },
      attribute: 'roof_material',
      value: 'tile',
      provenance: { supersedesFactId: old.id },
    });
    const second = factInput({
      subject: { type: 'property' },
      attribute: 'roof_material',
      value: 'metal',
      provenance: { supersedesFactId: first.id },
    });
    const supersede = (aggregate: PropertyAggregate, targetId: string) =>
      aggregate.facts.map((fact) =>
        fact.id === targetId ? { ...fact, status: 'SUPERSEDED' as const } : fact,
      );
    // FIX-HOME-003 D11: a successor supersedes a stored fact, never one new in the same save
    const refused = await appRejection(
      inTx((tx) =>
        repository.saveProperty(tx, { ...a, facts: [...supersede(a, old.id), second, first] }),
      ),
    );
    expect(refused.code).toBe('HOME_FACT_NOT_FOUND');
    expect(await load(a.property.id)).toEqual(a);

    const once = await inTx((tx) =>
      repository.saveProperty(tx, { ...a, facts: [...supersede(a, old.id), first] }),
    );
    const twice = await inTx((tx) =>
      repository.saveProperty(tx, { ...once, facts: [...supersede(once, first.id), second] }),
    );
    const ids = twice.facts.map((fact) => fact.id);
    expect(ids.indexOf(first.id)).toBeLessThan(ids.indexOf(second.id));
    expect(twice.facts.find((fact) => fact.id === second.id)?.provenance.supersedesFactId).toBe(
      first.id,
    );
    expect(
      twice.facts
        .filter((fact) => fact.attribute === 'roof_material')
        .map((fact) => [fact.id, fact.status]),
    ).toEqual([
      [old.id, 'SUPERSEDED'],
      [first.id, 'SUPERSEDED'],
      [second.id, 'REPORTED'],
    ]);
  });
});
