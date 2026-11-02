import type { Database, Transaction } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import type { FactInput, PropertyAggregate } from '../../domain/aggregates/property.js';
import {
  FACT_STATUSES,
  SOURCE_TYPES,
  factCategory,
  isInitialStatus,
  isRefusedConfirmation,
} from '../../domain/value-objects/provenance.js';
import {
  appRejection,
  connectTestDatabase,
  constraintOf,
  disputedState,
  factInput,
  newId,
  populatedState,
} from './home.test-support.js';
import { propertyRepository as repository } from './property-repository.js';

/**
 * AC-04 against a real PostgreSQL (FIX-HOME-001 decision D5): `listFacts` returns every fact under
 * exactly one Phase C category, the four exit-gate fixtures as recorded in the plan, and every
 * (source type, status) pair storage accepts as `factCategory` says; storage refuses the pairs that
 * would present machine or third-party output as confirmed, in provenance and in a fact's status.
 * Since FIX-HOME-003 (D3, D4, D11) storage accepts only the initial pairs, a user statement is
 * `REPORTED`, and the repository refuses a refused pair with its domain code before the database
 * sees it, so the database refusals are asserted by direct statements.
 */

describe('FIX-HOME-001 AC-04: the category query', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> => db().transaction(work);
  const create = () => inTx((tx) => repository.createProperty(tx, { householdId: newId() }));
  const withFacts = (aggregate: PropertyAggregate, facts: readonly FactInput[]) =>
    inTx((tx) =>
      repository.saveProperty(tx, { ...aggregate, facts: [...aggregate.facts, ...facts] }),
    );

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

  test('AC-04: the four exit-gate fixtures each come back once, under the category the plan records', async () => {
    const property = await create();
    const fixture = (
      sourceType: FactInput['provenance']['sourceType'],
      status: FactInput['status'],
      attribute: string,
    ) =>
      factInput({
        subject: { type: 'property' },
        attribute,
        value: true,
        status,
        provenance: { sourceType, status },
      });
    const userProvided = fixture('USER_PROVIDED', 'REPORTED', 'has_pool');
    const inferred = fixture('AI_INFERRED', 'INFERRED', 'has_attic');
    const template = fixture('BUILDER_TEMPLATE', 'EXPECTED_TEMPLATE', 'has_garage');
    const confirmed = fixture('TECHNICIAN_CONFIRMED', 'TECHNICIAN_CONFIRMED', 'has_gas');
    await withFacts(property, [userProvided, inferred, template, confirmed]);
    const listed = await inTx((tx) =>
      repository.listFacts(tx, property.property.id, { scope: 'all' }),
    );
    expect(listed.map((fact) => [fact.id, fact.category])).toEqual([
      [userProvided.id, 'USER_PROVIDED'],
      [inferred.id, 'INFERRED'],
      [template.id, 'TEMPLATE_DERIVED'],
      [confirmed.id, 'CONFIRMED'],
    ]);
  });

  test('AC-04: every pair storage accepts is listed once, under factCategory; a dispute keeps the category', async () => {
    const property = await create();
    // FIX-HOME-003 D4: storage accepts the initial pairs only, each on its own attribute (D5)
    const accepted = SOURCE_TYPES.flatMap((sourceType) =>
      FACT_STATUSES.filter((status) => isInitialStatus(sourceType, status)).map((status) =>
        factInput({
          subject: { type: 'property' },
          attribute: `pair_probe_${sourceType.toLowerCase()}_${status.toLowerCase()}`,
          value: `${sourceType}/${status}`,
          status,
          provenance: { sourceType, status },
        }),
      ),
    );
    expect(accepted).toHaveLength(14);
    const saved = await withFacts(property, accepted);
    const all = await inTx((tx) =>
      repository.listFacts(tx, property.property.id, { scope: 'all' }),
    );
    expect(all.map((fact) => fact.id)).toEqual(accepted.map((fact) => fact.id));
    for (const fact of all) {
      expect(fact.category).toBe(factCategory(fact.provenance.sourceType, fact.provenance.status));
    }
    const current = await inTx((tx) =>
      repository.listFacts(tx, property.property.id, { scope: 'current' }),
    );
    expect(current.map((fact) => fact.status)).not.toContain('SUPERSEDED');
    expect(current).toHaveLength(all.length); // no new fact starts SUPERSEDED
    // a dispute changes the current status, never the category
    const target = saved.facts.find(
      (fact) => fact.value === 'TECHNICIAN_CONFIRMED/TECHNICIAN_CONFIRMED',
    );
    if (target === undefined) throw new Error('fixture');
    await inTx((tx) => repository.saveProperty(tx, disputedState(saved, target.id)));
    const after = await inTx((tx) =>
      repository.listFacts(tx, property.property.id, { scope: 'current' }),
    );
    expect(after.find((fact) => fact.id === target.id)).toMatchObject({
      status: 'DISPUTED',
      category: 'CONFIRMED',
    });
  });

  test('AC-04: a confirmed status from a machine or third-party source is refused in provenance', async () => {
    const property = await create();
    let refused = 0;
    for (const sourceType of SOURCE_TYPES) {
      for (const status of FACT_STATUSES) {
        if (!isRefusedConfirmation(sourceType, status)) continue;
        refused += 1;
        // the repository refuses it first (FIX-HOME-003 D11) ...
        const error = await appRejection(
          withFacts(property, [
            factInput({
              subject: { type: 'property' },
              attribute: 'refused_probe',
              value: 1,
              status,
              provenance: { sourceType, status },
            }),
          ]),
        );
        expect(error.code, `${sourceType}/${status}`).toBe('HOME_FACT_SOURCE_INVALID');
        // ... and the database refuses the same row written directly
        const direct = await appRejection(
          inTx((tx) =>
            tx.query(
              `INSERT INTO home.fact_provenance (fact_id, property_id, source_type, observed_at,
                 recorded_at, status, created_by_type, created_by_id)
               VALUES ($1, $2, $3, now(), now(), $4, 'user', $5)`,
              [newId(), property.property.id, sourceType, status, newId()],
            ),
          ),
        );
        expect(constraintOf(direct), `${sourceType}/${status}`).toBe(
          'fact_provenance_confirmed_source_check',
        );
      }
    }
    expect(refused).toBe(12);
  });

  test('AC-04: a fact status raised to confirmed on an AI_INFERRED fact is refused by the repository and by home.facts_guard()', async () => {
    const property = await create();
    const inferred = factInput({
      subject: { type: 'property' },
      attribute: 'has_solar',
      value: true,
      provenance: { sourceType: 'AI_INFERRED' },
    });
    const saved = await withFacts(property, [inferred]);
    const error = await appRejection(
      inTx((tx) =>
        repository.saveProperty(tx, {
          ...saved,
          facts: saved.facts.map((fact) => ({ ...fact, status: 'TECHNICIAN_CONFIRMED' as const })),
        }),
      ),
    );
    // FIX-HOME-003 D4: no in-place move up the ladder
    expect(error.code).toBe('HOME_FACT_TRANSITION_INVALID');
    expect(error.details).toEqual({ current_status: 'INFERRED', operation: 'saveProperty' });
    const direct = await appRejection(
      inTx((tx) =>
        tx.query("UPDATE home.facts SET status = 'TECHNICIAN_CONFIRMED' WHERE id = $1", [
          inferred.id,
        ]),
      ),
    );
    expect(constraintOf(direct)).toBe('facts_confirmed_source_check');
    const listed = await inTx((tx) =>
      repository.listFacts(tx, property.property.id, { scope: 'all' }),
    );
    expect(listed.map((fact) => [fact.status, fact.category])).toEqual([['INFERRED', 'INFERRED']]);
  });

  test('AC-04: a system and an equipment item each come back with their origin category fact and its provenance', async () => {
    const created = await create();
    const { next, ids } = populatedState(created);
    await inTx((tx) => repository.saveProperty(tx, next));
    const listed = await inTx((tx) =>
      repository.listFacts(tx, created.property.id, { scope: 'current' }),
    );
    const origin = listed.filter((fact) => fact.attribute === 'category');
    expect(origin.map((fact) => [fact.subject, fact.value, fact.category])).toEqual([
      [{ type: 'system', systemId: ids.systemId }, 'water_heating', 'USER_PROVIDED'],
      [{ type: 'equipment', equipmentId: ids.equipmentId }, 'tank_water_heater', 'USER_PROVIDED'],
    ]);
    for (const fact of origin) {
      expect(fact.provenance.createdBy.type).toBe('user');
      expect(fact.provenance.recordedAt).toBeInstanceOf(Date);
    }
    expect(await inTx((tx) => repository.listFacts(tx, newId(), { scope: 'all' }))).toEqual([]);
  });
});
