import type { Database, Transaction } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { SYSTEM_ACTORS, type SystemActorRegistry } from '@fixora/platform-events';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import type { Fact, PropertyAggregate, PropertyState } from '../../domain/aggregates/property.js';
import {
  confirmFact,
  disputeFact,
  identifyEquipment,
  recordFact,
  supersedeFact,
} from '../../domain/state-machines/fact-operations.js';
import type { OperationResult } from '../../domain/state-machines/operation-support.js';
import {
  activateProperty,
  addEquipment,
  archiveProperty,
  createProperty,
  updatePropertyAddress,
} from '../../domain/state-machines/property-operations.js';
import {
  FIXTURE_ADDRESS,
  FIXTURE_SERIAL,
  appRejection,
  connectTestDatabase,
  constraintOf,
  contend,
  factInput,
  newId,
  populatedState,
  userActor,
} from './home.test-support.js';
import {
  LOCK_PROPERTY_SQL,
  createPropertyRepository,
  propertyRepository as repository,
} from './property-repository.js';

/**
 * FIX-HOME-003 AC-01 to AC-06, AC-09 and AC-10 against a real PostgreSQL (decisions D1 to D11): the
 * domain operations' states persist through `saveProperty`; an illegal move is refused by the
 * repository with the domain code and, written directly, by `home.properties_guard()` or
 * `home.facts_guard()` with its constraint name; supersession history stays readable; and of an
 * activation and an archive at one version exactly one commits. Fresh uuids per test; assertions
 * only over the rows each test created.
 */

const JOB_ACTOR_ID = '6f2b9d4e-1c3a-4e5f-8a7b-9c0d1e2f3a4b';
const TEST_REGISTRY: SystemActorRegistry = {
  version: SYSTEM_ACTORS.version,
  entries: [
    ...SYSTEM_ACTORS.entries,
    {
      key: 'home.test-job',
      actor_id: JOB_ACTOR_ID,
      kind: 'job',
      owner: 'FIX-HOME-003',
      since: SYSTEM_ACTORS.version,
      description: 'Test only.',
    },
  ],
};

const T1 = new Date('2026-10-15T09:00:00.000Z');
const user = userActor();
const assertion = { sourceType: 'USER_PROVIDED', observedAt: T1 } as const;

describe('FIX-HOME-003: transitions against a real PostgreSQL', () => {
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
  const save = (state: PropertyState) => inTx((tx) => repository.saveProperty(tx, state));
  const apply = (result: OperationResult) => save(result.state);
  /** A stored property with the FIX-HOME-001 AC-02 content and an address, `DRAFT`, version 2. */
  const populated = async (): Promise<PropertyAggregate> => {
    const { state } = createProperty({ id: newId(), householdId: newId() }, user);
    const created = await inTx((tx) => repository.createProperty(tx, state));
    return save(populatedState(created).next);
  };
  const active = async (): Promise<PropertyAggregate> =>
    apply(activateProperty(await populated(), user));
  const fact = (aggregate: PropertyAggregate, attribute: string): Fact => {
    const found = aggregate.facts.find(
      (item) => item.attribute === attribute && item.status !== 'SUPERSEDED',
    );
    if (found === undefined) throw new Error(`fixture: no current ${attribute}`);
    return found;
  };
  const statuses = (facts: readonly { id: string; status: string }[]) =>
    Object.fromEntries(facts.map((item) => [item.id, item.status]));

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

  describe('the Property lifecycle (AC-01, AC-03, AC-04)', () => {
    test('create, address and activate persist in one transaction; archive persists after', async () => {
      const id = newId();
      const activated = await inTx(async (tx) => {
        const created = await repository.createProperty(
          tx,
          createProperty({ id, householdId: newId() }, user).state,
        );
        expect(created.property.status).toBe('DRAFT');
        const addressed = await repository.saveProperty(
          tx,
          updatePropertyAddress(created, { address: FIXTURE_ADDRESS }, user).state,
        );
        return repository.saveProperty(tx, activateProperty(addressed, user).state);
      });
      expect(activated.property).toMatchObject({ id, status: 'ACTIVE', version: 3 });
      expect(activated.address).toMatchObject(FIXTURE_ADDRESS);
      const archived = await apply(archiveProperty(activated, user));
      expect(archived.property).toMatchObject({ status: 'ARCHIVED', version: 4 });
      expect(archived.property.statusChangedAt.getTime()).toBeGreaterThanOrEqual(
        activated.property.statusChangedAt.getTime(),
      );
      expect(await load(id)).toEqual(archived);
    });

    test('D2: a DRAFT property without an address archives', async () => {
      const { state } = createProperty({ id: newId(), householdId: newId() }, user);
      const created = await inTx((tx) => repository.createProperty(tx, state));
      const archived = await apply(archiveProperty(created, user));
      expect(archived.property.status).toBe('ARCHIVED');
      expect(archived.address).toBeNull();
    });

    test('AC-03: a hand-built activation without an address is HOME_PROPERTY_ADDRESS_REQUIRED, nothing written', async () => {
      const { state } = createProperty({ id: newId(), householdId: newId() }, user);
      const created = await inTx((tx) => repository.createProperty(tx, state));
      const error = await appRejection(
        save({ ...created, property: { ...created.property, status: 'ACTIVE' } }),
      );
      expect(error.code).toBe('HOME_PROPERTY_ADDRESS_REQUIRED');
      expect(await load(created.property.id)).toEqual(created);
    });

    test('AC-01: ACTIVE -> DRAFT is refused by the repository and by properties_guard', async () => {
      const stored = await active();
      const error = await appRejection(
        save({ ...stored, property: { ...stored.property, status: 'DRAFT' } }),
      );
      expect(error.code).toBe('HOME_PROPERTY_TRANSITION_INVALID');
      expect(error.details).toEqual({ current_status: 'ACTIVE', target_status: 'DRAFT' });
      const direct = await appRejection(
        inTx((tx) =>
          tx.query("UPDATE home.properties SET status = 'DRAFT' WHERE id = $1", [
            stored.property.id,
          ]),
        ),
      );
      expect(constraintOf(direct)).toBe('properties_status_transition_check');
      expect(await load(stored.property.id)).toEqual(stored);
    });

    test('AC-04: a stored ARCHIVED property refuses every save and every operation; nothing written', async () => {
      const archived = await apply(archiveProperty(await active(), user));
      const roof = fact(archived, 'roof_material');
      const attempts: readonly PropertyState[] = [
        { ...archived, property: { ...archived.property, status: 'ACTIVE' } },
        archived,
        {
          ...archived,
          facts: [
            ...archived.facts,
            factInput({ subject: { type: 'property' }, attribute: 'pool', value: true }),
          ],
        },
        {
          ...archived,
          systems: [...archived.systems, { id: newId(), categoryKey: 'plumbing' }],
        },
        { ...archived, address: { ...FIXTURE_ADDRESS, line1: '1 Other Street' } },
      ];
      for (const attempt of attempts) {
        expect((await appRejection(save(attempt))).code).toBe('HOME_PROPERTY_ARCHIVED');
      }
      expect(() => disputeFact(archived, { factId: roof.id, disputedAt: T1 }, user)).toThrow(
        expect.objectContaining({ code: 'HOME_PROPERTY_ARCHIVED' }),
      );
      for (const status of ['ACTIVE', 'DRAFT']) {
        const direct = await appRejection(
          inTx((tx) =>
            tx.query('UPDATE home.properties SET status = $2 WHERE id = $1', [
              archived.property.id,
              status,
            ]),
          ),
        );
        expect(constraintOf(direct)).toBe('properties_status_transition_check');
      }
      expect(await load(archived.property.id)).toEqual(archived);
    });
  });

  describe('the fact lifecycle (AC-02, AC-05)', () => {
    test('every fact operation persists what it produced', async () => {
      let stored = await active();
      const steps: readonly ((aggregate: PropertyAggregate) => OperationResult)[] = [
        (aggregate) =>
          disputeFact(
            aggregate,
            { factId: fact(aggregate, 'roof_material').id, disputedAt: T1, reasonCode: 'wrong' },
            user,
          ),
        (aggregate) =>
          supersedeFact(
            aggregate,
            {
              factId: fact(aggregate, 'roof_material').id,
              successor: { factId: newId(), value: 'metal', assertion },
            },
            user,
          ),
        (aggregate) =>
          confirmFact(
            aggregate,
            {
              factId: fact(aggregate, 'year_built').id,
              successorId: newId(),
              sourceType: 'HUMAN_REVIEWED',
              observedAt: T1,
            },
            user,
          ),
        (aggregate) =>
          identifyEquipment(
            aggregate,
            {
              equipmentId: aggregate.equipment[0]?.id ?? '',
              identifierType: 'serial',
              value: 'SN-NEXT-1',
              factId: newId(),
              assertion,
            },
            user,
          ),
        (aggregate) =>
          recordFact(
            aggregate,
            {
              factId: newId(),
              subject: { type: 'property' },
              attribute: 'stories',
              value: 2,
              assertion: { sourceType: 'AI_INFERRED', observedAt: T1, confidence: 0.61 },
            },
            user,
          ),
      ];
      for (const step of steps) {
        const result = step(stored);
        const saved = await apply(result);
        expect(statuses(saved.facts)).toEqual(statuses(result.state.facts));
        expect(saved.property.version).toBe(stored.property.version + 1);
        for (const moved of result.transition.facts) {
          expect(saved.facts.find((item) => item.id === moved.factId)?.status).toBe(moved.to);
        }
        stored = saved;
      }
      expect(stored.disputes).toHaveLength(1);
      expect(stored.disputes[0]).toMatchObject({ disputedBy: user, reasonCode: 'wrong' });
      expect(await load(stored.property.id)).toEqual(stored);
    });

    test('review fix: a disputed technician-confirmed fact re-affirmed at its rank persists (D5, D7)', async () => {
      let stored = await active();
      const confirmFrom = (aggregate: PropertyAggregate, factId: string) =>
        confirmFact(
          aggregate,
          { factId, successorId: newId(), sourceType: 'TECHNICIAN_CONFIRMED', observedAt: T1 },
          user,
        );
      stored = await apply(confirmFrom(stored, fact(stored, 'year_built').id));
      const confirmed = fact(stored, 'year_built');
      expect(confirmed.status).toBe('TECHNICIAN_CONFIRMED');
      stored = await apply(disputeFact(stored, { factId: confirmed.id, disputedAt: T1 }, user));
      expect(fact(stored, 'year_built').status).toBe('DISPUTED');
      const result = confirmFrom(stored, confirmed.id);
      stored = await apply(result);
      const current = fact(stored, 'year_built');
      expect(current).toMatchObject({
        value: confirmed.value,
        status: 'TECHNICIAN_CONFIRMED',
        provenance: { sourceType: 'TECHNICIAN_CONFIRMED', supersedesFactId: confirmed.id },
      });
      expect(stored.facts.find((item) => item.id === confirmed.id)?.status).toBe('SUPERSEDED');
      expect(await load(stored.property.id)).toEqual(stored);
    });

    test('an in-place move to a confirmed status is refused by the repository and by facts_guard', async () => {
      const stored = await active();
      const roof = fact(stored, 'roof_material');
      const year = fact(stored, 'year_built');
      for (const target of [roof, year]) {
        const error = await appRejection(
          save({
            ...stored,
            facts: stored.facts.map((item) =>
              item.id === target.id ? { ...item, status: 'HUMAN_REVIEWED' as const } : item,
            ),
          }),
        );
        expect(error.code).toBe('HOME_FACT_TRANSITION_INVALID');
        expect(error.details).toEqual({
          current_status: target.status,
          operation: 'saveProperty',
        });
      }
      const direct = async (id: string) =>
        constraintOf(
          await appRejection(
            inTx((tx) =>
              tx.query("UPDATE home.facts SET status = 'HUMAN_REVIEWED' WHERE id = $1", [id]),
            ),
          ),
        );
      // a homeowner statement moves only to DISPUTED or SUPERSEDED
      expect(await direct(roof.id)).toBe('facts_status_transition_check');
      // AC-05: an AI fact never carries a confirmed status
      expect(await direct(year.id)).toBe('facts_confirmed_source_check');
      expect(await load(stored.property.id)).toEqual(stored);
    });

    test('a superseded fact keeps its status; a dispute needs its record', async () => {
      const base = await active();
      const roof = fact(base, 'roof_material');
      const superseded = await apply(
        supersedeFact(
          base,
          { factId: roof.id, successor: { factId: newId(), value: 'tile', assertion } },
          user,
        ),
      );
      const revived = await appRejection(
        save({
          ...superseded,
          facts: superseded.facts.map((item) =>
            item.id === roof.id ? { ...item, status: 'REPORTED' as const } : item,
          ),
        }),
      );
      expect(revived.code).toBe('HOME_FACT_TRANSITION_INVALID');
      expect(revived.details).toEqual({ current_status: 'SUPERSEDED', operation: 'saveProperty' });
      const directRevive = await appRejection(
        inTx((tx) =>
          tx.query("UPDATE home.facts SET status = 'REPORTED' WHERE id = $1", [roof.id]),
        ),
      );
      expect(constraintOf(directRevive)).toBe('facts_superseded_final_check');

      const year = fact(superseded, 'year_built');
      const undocumented = await appRejection(
        save({
          ...superseded,
          facts: superseded.facts.map((item) =>
            item.id === year.id ? { ...item, status: 'DISPUTED' as const } : item,
          ),
        }),
      );
      expect(undocumented.code).toBe('HOME_FACT_TRANSITION_INVALID');
      const directDispute = await appRejection(
        inTx((tx) =>
          tx.query("UPDATE home.facts SET status = 'DISPUTED' WHERE id = $1", [year.id]),
        ),
      );
      expect(constraintOf(directDispute)).toBe('facts_dispute_record_check');
      expect(await load(base.property.id)).toEqual(superseded);
    });

    test('precedence: a technician-confirmed fact superseded by inference is refused by the repository and by facts_guard', async () => {
      const stored = await active();
      const fuel = fact(stored, 'fuel_type');
      expect(fuel.provenance.status).toBe('TECHNICIAN_CONFIRMED');
      const weaker = factInput({
        subject: fuel.subject,
        attribute: 'fuel_type',
        value: 'electric',
        provenance: { sourceType: 'AI_INFERRED', supersedesFactId: fuel.id },
      });
      const error = await appRejection(
        save({
          ...stored,
          facts: [
            ...stored.facts.map((item) =>
              item.id === fuel.id ? { ...item, status: 'SUPERSEDED' as const } : item,
            ),
            weaker,
          ],
        }),
      );
      expect(error.code).toBe('HOME_FACT_TRANSITION_INVALID');
      expect(error.details).toEqual({
        current_status: 'TECHNICIAN_CONFIRMED',
        operation: 'saveProperty',
      });
      const equipmentId = fuel.subject.type === 'equipment' ? fuel.subject.equipmentId : '';
      const direct = await appRejection(
        inTx(async (tx) => {
          await tx.query("UPDATE home.facts SET status = 'SUPERSEDED' WHERE id = $1", [fuel.id]);
          await tx.query(
            `INSERT INTO home.fact_provenance (fact_id, property_id, source_type, observed_at,
               recorded_at, status, created_by_type, created_by_id, supersedes_fact_id)
             VALUES ($1, $2, 'AI_INFERRED', now(), now(), 'INFERRED', 'user', $3, $4)`,
            [weaker.id, stored.property.id, newId(), fuel.id],
          );
          await tx.query(
            `INSERT INTO home.facts (id, property_id, subject_type, equipment_id, attribute, value, status)
             VALUES ($1, $2, 'equipment', $3, 'fuel_type', '"electric"'::jsonb, 'INFERRED')`,
            [weaker.id, stored.property.id, equipmentId],
          );
        }),
      );
      expect(constraintOf(direct)).toBe('facts_supersession_precedence_check');
      expect(await load(stored.property.id)).toEqual(stored);
    });

    test('AC-05: a confirming source from a system actor is refused by the repository and by fact_provenance_confirmed_actor_check', async () => {
      const stored = await active();
      const withRegistry = createPropertyRepository({ systemActors: TEST_REGISTRY });
      const confirmed = factInput({
        subject: { type: 'property' },
        attribute: 'stories',
        value: 2,
        provenance: {
          sourceType: 'HUMAN_REVIEWED',
          createdBy: { type: 'system', id: JOB_ACTOR_ID },
        },
      });
      const error = await appRejection(
        inTx((tx) =>
          withRegistry.saveProperty(tx, { ...stored, facts: [...stored.facts, confirmed] }),
        ),
      );
      expect(error.code).toBe('HOME_FACT_CONFIRMATION_ACTOR_INVALID');
      const direct = await appRejection(
        inTx((tx) =>
          tx.query(
            `INSERT INTO home.fact_provenance (fact_id, property_id, source_type, observed_at,
               recorded_at, status, created_by_type, created_by_id)
             VALUES ($1, $2, 'HUMAN_REVIEWED', now(), now(), 'HUMAN_REVIEWED', 'system', $3)`,
            [newId(), stored.property.id, JOB_ACTOR_ID],
          ),
        ),
      );
      expect(constraintOf(direct)).toBe('fact_provenance_confirmed_actor_check');
      expect(await load(stored.property.id)).toEqual(stored);
    });
  });

  describe('AC-06: supersession history stays readable', () => {
    test('after confirmFact (value kept and corrected) and supersedeFact', async () => {
      let stored = await active();
      const year = fact(stored, 'year_built');
      const roof = fact(stored, 'roof_material');
      const kept = confirmFact(
        stored,
        { factId: year.id, successorId: newId(), sourceType: 'HUMAN_REVIEWED', observedAt: T1 },
        user,
      );
      stored = await apply(kept);
      const keptId = kept.transition.facts[1]?.factId ?? '';
      const corrected = confirmFact(
        stored,
        {
          factId: keptId,
          successorId: newId(),
          sourceType: 'TECHNICIAN_CONFIRMED',
          observedAt: T1,
          value: 2001,
        },
        user,
      );
      stored = await apply(corrected);
      const correctedId = corrected.transition.facts[1]?.factId ?? '';
      const replaced = supersedeFact(
        stored,
        { factId: roof.id, successor: { factId: newId(), value: 'slate', assertion } },
        user,
      );
      stored = await apply(replaced);
      const replacementId = replaced.transition.facts[1]?.factId ?? '';

      const all = await inTx((tx) =>
        repository.listFacts(tx, stored.property.id, { scope: 'all' }),
      );
      const current = await inTx((tx) =>
        repository.listFacts(tx, stored.property.id, { scope: 'current' }),
      );
      const byId = new Map(all.map((item) => [item.id, item]));
      for (const earlier of [year, roof]) {
        expect(byId.get(earlier.id)?.status).toBe('SUPERSEDED');
        expect(byId.get(earlier.id)?.provenance).toEqual(earlier.provenance);
        expect(byId.get(earlier.id)?.value).toEqual(earlier.value);
      }
      expect(byId.get(keptId)).toMatchObject({
        status: 'SUPERSEDED',
        value: 1998,
        category: 'CONFIRMED',
        provenance: { sourceType: 'HUMAN_REVIEWED', supersedesFactId: year.id, createdBy: user },
      });
      expect(byId.get(correctedId)).toMatchObject({
        status: 'TECHNICIAN_CONFIRMED',
        value: 2001,
        category: 'CONFIRMED',
        provenance: { supersedesFactId: keptId },
      });
      expect(byId.get(replacementId)).toMatchObject({
        status: 'REPORTED',
        category: 'USER_PROVIDED',
        provenance: { supersedesFactId: roof.id },
      });
      const currentIds = current.map((item) => item.id);
      expect(currentIds).toContain(correctedId);
      expect(currentIds).toContain(replacementId);
      expect(currentIds).not.toContain(year.id);
      expect(currentIds).not.toContain(keptId);
      expect(all).toHaveLength(current.length + 3);
    });
  });

  describe('AC-09: identification persisted', () => {
    test('a second serial supersedes the first; the first identifier row stays; the model is independent', async () => {
      const stored = await active();
      const equipmentId = stored.equipment[0]?.id ?? '';
      const serial = fact(stored, 'identifier.serial');
      const model = fact(stored, 'identifier.model');
      const once = await apply(
        identifyEquipment(
          stored,
          { equipmentId, identifierType: 'serial', value: 'SN-SECOND', factId: newId(), assertion },
          user,
        ),
      );
      const twice = await apply(
        identifyEquipment(
          once,
          { equipmentId, identifierType: 'serial', value: 'SN-THIRD', factId: newId(), assertion },
          user,
        ),
      );
      const serials = twice.facts.filter((item) => item.attribute === 'identifier.serial');
      expect(serials.map((item) => item.status)).toEqual(['SUPERSEDED', 'SUPERSEDED', 'REPORTED']);
      expect(serials[1]?.provenance.supersedesFactId).toBe(serial.id);
      expect(serials[2]?.provenance.supersedesFactId).toBe(serials[1]?.id);
      expect(
        twice.identifiers
          .filter((item) => item.identifierType === 'serial')
          .map((item) => [item.factId, item.value]),
      ).toEqual([
        [serial.id, FIXTURE_SERIAL],
        [serials[1]?.id, 'SN-SECOND'],
        [serials[2]?.id, 'SN-THIRD'],
      ]);
      expect(twice.facts.find((item) => item.id === model.id)?.status).toBe(model.status);
      expect(twice.identifiers.filter((item) => item.identifierType === 'model')).toEqual(
        stored.identifiers.filter((item) => item.identifierType === 'model'),
      );
    });

    test('a technician first serial reading of a new item is stored TECHNICIAN_CONFIRMED', async () => {
      const stored = await active();
      const added = await apply(
        addEquipment(
          stored,
          {
            equipmentId: newId(),
            systemId: stored.systems[0]?.id ?? '',
            categoryKey: 'tankless_water_heater',
            categoryFactId: newId(),
            assertion,
          },
          user,
        ),
      );
      const item = added.equipment.at(-1);
      const technician = userActor();
      const read = identifyEquipment(
        added,
        {
          equipmentId: item?.id ?? '',
          identifierType: 'serial',
          value: 'SN-TECH-1',
          factId: newId(),
          assertion: { sourceType: 'TECHNICIAN_CONFIRMED', observedAt: T1, confidence: 1 },
        },
        technician,
      );
      const saved = await apply(read);
      const newFact = saved.facts.find(
        (candidate) => candidate.id === read.transition.facts[0]?.factId,
      );
      expect(newFact).toMatchObject({
        status: 'TECHNICIAN_CONFIRMED',
        provenance: {
          sourceType: 'TECHNICIAN_CONFIRMED',
          createdBy: technician,
          supersedesFactId: null,
        },
      });
      expect(saved.identifiers.at(-1)).toMatchObject({ equipmentId: item?.id, value: 'SN-TECH-1' });
    });
  });

  describe('AC-10: activation and archive at one version', () => {
    for (const order of ['activate first', 'archive first'] as const) {
      test(`${order}: exactly one commits, the other is VERSION_CONFLICT, the store holds the winner`, async () => {
        const draft = await populated();
        const activate = (tx: Transaction) =>
          repository.saveProperty(tx, activateProperty(draft, user).state);
        const archive = (tx: Transaction) =>
          repository.saveProperty(tx, archiveProperty(draft, user).state);
        const [first, second] = await contend(
          db(),
          order === 'activate first' ? activate : archive,
          order === 'activate first' ? archive : activate,
          (sql) => sql === LOCK_PROPERTY_SQL,
        );
        if (!first.ok) throw first.error;
        expect(second.ok).toBe(false);
        if (second.ok) throw new Error('both committed');
        expect(second.error).toMatchObject({
          code: 'VERSION_CONFLICT',
          details: { current_version: draft.property.version + 1 },
        });
        expect(first.value.property.status).toBe(
          order === 'activate first' ? 'ACTIVE' : 'ARCHIVED',
        );
        expect(await load(draft.property.id)).toEqual(first.value);
      });
    }
  });
});
