import type { Database, Transaction } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { isAppError } from '@fixora/platform-errors';
import { SYSTEM_ACTORS, type SystemActorRegistry } from '@fixora/platform-events';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import type {
  FactInput,
  PropertyAggregate,
  PropertyState,
} from '../../domain/aggregates/property.js';
import {
  FIXTURE_ADDRESS,
  appRejection,
  connectTestDatabase,
  constraintOf,
  contend,
  disputeInput,
  factInput,
  newId,
  populatedState,
  rejection,
} from './home.test-support.js';
import {
  LOCK_PROPERTY_SQL,
  createPropertyRepository,
  propertyRepository as repository,
} from './property-repository.js';

/**
 * AC-02 and AC-07 against a real PostgreSQL (FIX-HOME-001 decisions D3, D9 to D11): the Property
 * aggregate saves and loads unchanged; a save writes only the difference and refuses any other
 * change before a child write; a stale save writes nothing and fails with `VERSION_CONFLICT`, and of
 * two concurrent saves at one version exactly one commits. Since FIX-HOME-003 (D1, D11) a property
 * is created `DRAFT` only, activation carries an address and a dispute carries its record. Fresh
 * uuids per test; assertions only over the rows each test created.
 */

const JOB_ACTOR_ID = '5d7c2a10-4b8e-4f1a-9c3d-2e6f8a0b1c4d';
const TEST_REGISTRY: SystemActorRegistry = {
  version: 2,
  entries: [
    ...SYSTEM_ACTORS.entries,
    {
      key: 'home.test-job',
      actor_id: JOB_ACTOR_ID,
      kind: 'job',
      owner: 'FIX-HOME-001',
      since: 2,
      description: 'Test only.',
    },
  ],
};

describe('FIX-HOME-001 AC-02 and AC-07: the Property repository against a real PostgreSQL', () => {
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
  const create = () => inTx((tx) => repository.createProperty(tx, { householdId: newId() }));
  /** A property saved once with the AC-02 content, at version 2. */
  const populated = async () => {
    const created = await create();
    const { next, ids } = populatedState(created);
    return { saved: await inTx((tx) => repository.saveProperty(tx, next)), ids };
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

  test('createProperty: version 1, DRAFT, a server id or the supplied one, with or without an address', async () => {
    const householdId = newId();
    const created = await inTx((tx) =>
      repository.createProperty(tx, { householdId, status: 'DRAFT' }),
    );
    expect(created.property).toMatchObject({ householdId, status: 'DRAFT', version: 1 });
    expect(created.property.id).toMatch(/^[0-9a-f-]{36}$/);
    expect([created.address, created.systems, created.facts, created.disputes]).toEqual([
      null,
      [],
      [],
      [],
    ]);
    const id = newId();
    const withAddress = await inTx((tx) =>
      repository.createProperty(tx, { id, householdId, address: FIXTURE_ADDRESS }),
    );
    expect(withAddress.property).toMatchObject({ id, status: 'DRAFT' });
    expect(withAddress.address).toMatchObject(FIXTURE_ADDRESS);
    expect(await load(id)).toEqual(withAddress);
  });

  test('FIX-HOME-003 D1: createProperty in any status but DRAFT is HOME_PROPERTY_TRANSITION_INVALID, and nothing is written', async () => {
    for (const status of ['ACTIVE', 'ARCHIVED'] as const) {
      const id = newId();
      const error = await appRejection(
        inTx((tx) =>
          repository.createProperty(tx, {
            id,
            householdId: newId(),
            status,
            address: FIXTURE_ADDRESS,
          } as unknown as Parameters<typeof repository.createProperty>[1]),
        ),
      );
      expect(error.code, status).toBe('HOME_PROPERTY_TRANSITION_INVALID');
      expect(error.details, status).toEqual({ target_status: status });
      expect(await inTx((tx) => repository.loadProperty(tx, id)), status).toBeUndefined();
    }
  });

  test('createProperty: a duplicate id is HOME_WRITE_REJECTED, never a second row', async () => {
    const created = await create();
    const error = await appRejection(
      inTx((tx) =>
        repository.createProperty(tx, {
          id: created.property.id,
          householdId: newId(),
          status: 'DRAFT',
        }),
      ),
    );
    expect(error.code).toBe('HOME_WRITE_REJECTED');
    expect(constraintOf(error)).toBe('properties_pkey');
    expect(await load(created.property.id)).toEqual(created);
  });

  test('AC-02: a property with an address, a system, an item with a model and a serial, and facts of four sources saves and loads unchanged', async () => {
    const created = await create();
    const { next, ids } = populatedState(created);
    const saved = await inTx((tx) => repository.saveProperty(tx, next));
    const loaded = await load(created.property.id);
    expect(loaded).toEqual(saved);
    expect(loaded.property.version).toBe(2);
    expect(loaded.address).toMatchObject(FIXTURE_ADDRESS);
    expect(loaded.systems.map(({ id, categoryKey }) => ({ id, categoryKey }))).toEqual(
      next.systems,
    );
    expect(
      loaded.equipment.map(({ id, systemId, categoryKey }) => ({ id, systemId, categoryKey })),
    ).toEqual(next.equipment);
    expect(
      loaded.identifiers.map(({ factId, equipmentId, identifierType, value }) => ({
        factId,
        equipmentId,
        identifierType,
        value,
      })),
    ).toEqual(next.identifiers);
    expect(loaded.identifiers.map((item) => item.factId)).toEqual([
      ids.modelFactId,
      ids.serialFactId,
    ]);
    // every caller-owned field of every fact equals the input; recordedAt is the server's
    expect(loaded.facts).toHaveLength(next.facts.length);
    for (const [index, input] of next.facts.entries()) {
      const fact = loaded.facts[index];
      expect(fact?.propertyId).toBe(created.property.id);
      const { recordedAt, ...provenance } = fact?.provenance ?? { recordedAt: undefined };
      expect({
        id: fact?.id,
        subject: fact?.subject,
        attribute: fact?.attribute,
        value: fact?.value,
        status: fact?.status,
        provenance,
      }).toEqual(input);
      expect(recordedAt).toBeInstanceOf(Date);
    }
    expect(new Set(loaded.facts.map((fact) => fact.provenance.sourceType))).toEqual(
      new Set([
        'USER_PROVIDED',
        'DOCUMENT_EXTRACTED',
        'AI_INFERRED',
        'BUILDER_TEMPLATE',
        'TECHNICIAN_CONFIRMED',
      ]),
    );
    // D11: a confidence with more than four decimals comes back as supplied
    expect(loaded.facts.map((fact) => fact.provenance.confidence)).toContain(0.8734512);
  });

  test('a second save writes only the difference: the address replaced in place, a fact status changed, a new fact added', async () => {
    const { saved } = await populated();
    const target = saved.facts.find((fact) => fact.attribute === 'year_built');
    if (target === undefined) throw new Error('fixture');
    const added = factInput({ subject: { type: 'property' }, attribute: 'stories', value: 2 });
    const dispute = disputeInput(target.id, { reasonCode: 'wrong_value' });
    const next: PropertyState = {
      ...saved,
      address: { ...FIXTURE_ADDRESS, line2: null, postalCode: '77036' },
      facts: [
        ...saved.facts.map((fact) =>
          fact.id === target.id ? { ...fact, status: 'DISPUTED' as const } : fact,
        ),
        added,
      ],
      disputes: [dispute],
    };
    const result = await inTx((tx) => repository.saveProperty(tx, next));
    expect(result.property.version).toBe(3);
    expect(result.address).toMatchObject({ line2: null, postalCode: '77036' });
    expect(result.address?.createdAt).toEqual(saved.address?.createdAt);
    const disputed = result.facts.find((fact) => fact.id === target.id);
    expect(disputed?.status).toBe('DISPUTED');
    expect(disputed?.provenance).toEqual(target.provenance); // the provenance row is untouched
    expect(result.disputes).toEqual([
      {
        ...dispute,
        propertyId: saved.property.id,
        recordedAt: result.disputes[0]?.recordedAt,
      },
    ]);
    expect(result.disputes[0]?.recordedAt).toBeInstanceOf(Date);
    expect(result.facts.map((fact) => fact.id)).toEqual([
      ...saved.facts.map((fact) => fact.id),
      added.id,
    ]);
    expect(await load(saved.property.id)).toEqual(result);
  });

  test('statusChangedAt moves only when the status changes', async () => {
    const created = await create();
    const same = await inTx((tx) => repository.saveProperty(tx, created));
    expect(same.property.statusChangedAt).toEqual(created.property.statusChangedAt);
    // FIX-HOME-003 D1: activation carries the address
    const activated = await inTx((tx) =>
      repository.saveProperty(tx, {
        ...same,
        address: FIXTURE_ADDRESS,
        property: { ...same.property, status: 'ACTIVE' },
      }),
    );
    expect(activated.property.status).toBe('ACTIVE');
    expect(activated.property.statusChangedAt.getTime()).toBeGreaterThan(
      created.property.statusChangedAt.getTime(),
    );
  });

  test('D9: any change to a stored child other than an address or a fact status is a TypeError, and nothing is written', async () => {
    const { saved, ids } = await populated();
    const [firstFact] = saved.facts;
    if (firstFact === undefined) throw new Error('fixture');
    const replaceFact = (fact: FactInput): PropertyState => ({
      ...saved,
      facts: saved.facts.map((stored) => (stored.id === fact.id ? fact : stored)),
    });
    const valueFact = saved.facts.find((fact) => fact.attribute === 'roof_material');
    if (valueFact === undefined) throw new Error('fixture');
    const newSystemId = newId();
    const cases: readonly [string, PropertyState, RegExp][] = [
      ['remove the address', { ...saved, address: null }, /removes the stored address/],
      ['remove a fact', { ...saved, facts: saved.facts.slice(1) }, /removes a stored fact/],
      ['change a value', replaceFact({ ...valueFact, value: 'slate' }), /stored value/],
      [
        'change a provenance field',
        replaceFact({
          ...firstFact,
          provenance: { ...firstFact.provenance, confidence: 0.5 },
        }),
        /provenance\.confidence/,
      ],
      [
        'change a system category',
        {
          ...saved,
          systems: saved.systems.map((system) => ({ ...system, categoryKey: 'plumbing' })),
        },
        /categoryKey/,
      ],
      [
        'change an identifier',
        {
          ...saved,
          identifiers: saved.identifiers.map((item) => ({ ...item, value: 'SN-OTHER' })),
        },
        /removes or changes a stored identifier/,
      ],
      [
        'move the property to another household',
        { ...saved, property: { ...saved.property, householdId: newId() } },
        /householdId/,
      ],
      [
        'add a system without its origin fact',
        { ...saved, systems: [...saved.systems, { id: newSystemId, categoryKey: 'electrical' }] },
        /origin category fact/,
      ],
      [
        'add an identifier whose type does not match its fact',
        (() => {
          const fact = factInput({
            subject: { type: 'equipment', equipmentId: ids.equipmentId },
            attribute: 'identifier.model',
            value: null,
          });
          return {
            ...saved,
            facts: [...saved.facts, fact],
            identifiers: [
              ...saved.identifiers,
              {
                factId: fact.id,
                equipmentId: ids.equipmentId,
                identifierType: 'serial' as const,
                value: 'SN-2',
              },
            ],
          };
        })(),
        /identifierType matching/,
      ],
      [
        'add an identifier fact without its identifier',
        {
          ...saved,
          facts: [
            ...saved.facts,
            factInput({
              subject: { type: 'equipment', equipmentId: ids.equipmentId },
              attribute: 'identifier.serial',
              value: null,
            }),
          ],
        },
        /needs its identifier/,
      ],
    ];
    for (const [name, next, message] of cases) {
      const error = await rejection(inTx((tx) => repository.saveProperty(tx, next)));
      expect(error, name).toBeInstanceOf(TypeError);
      expect(String(error), name).toMatch(message);
      expect(await load(saved.property.id), name).toEqual(saved);
    }
  });

  test('an unknown property is HOME_PROPERTY_NOT_FOUND', async () => {
    const created = await create();
    const error = await appRejection(
      inTx((tx) =>
        repository.saveProperty(tx, {
          ...created,
          property: { ...created.property, id: newId() },
        }),
      ),
    );
    expect(error.code).toBe('HOME_PROPERTY_NOT_FOUND');
    expect(await inTx((tx) => repository.loadProperty(tx, newId()))).toBeUndefined();
  });

  test('D11: a system actor must be a registry entry; a test registry admits one, the real one does not yet', async () => {
    const created = await create();
    const next: PropertyState = {
      ...created,
      facts: [
        factInput({
          subject: { type: 'property' },
          attribute: 'lot_size_sqft',
          value: 7200,
          provenance: {
            sourceType: 'SYSTEM_DERIVED',
            createdBy: { type: 'system', id: JOB_ACTOR_ID },
          },
        }),
      ],
    };
    const refused = await rejection(inTx((tx) => repository.saveProperty(tx, next)));
    expect(String(refused)).toMatch(/ACTOR_SYSTEM_UNREGISTERED/);
    const withRegistry = createPropertyRepository({ systemActors: TEST_REGISTRY });
    const saved = await inTx((tx) => withRegistry.saveProperty(tx, next));
    expect(saved.facts[0]?.provenance.createdBy).toEqual({ type: 'system', id: JOB_ACTOR_ID });
  });

  test('AC-07: a save at a stale version writes nothing and fails with VERSION_CONFLICT', async () => {
    const created = await create();
    const first = await inTx((tx) =>
      repository.saveProperty(tx, { ...created, address: FIXTURE_ADDRESS }),
    );
    const { next } = populatedState(created); // built from version 1
    const error = await appRejection(inTx((tx) => repository.saveProperty(tx, next)));
    expect(error.code).toBe('VERSION_CONFLICT');
    expect(error.details).toEqual({ current_version: 2 });
    expect(await load(created.property.id)).toEqual(first);
  });

  test('AC-07: of two concurrent saves at the same version exactly one commits; the other writes nothing', async () => {
    const created = await create();
    const fact = (value: number) =>
      factInput({ subject: { type: 'property' }, attribute: 'bedrooms', value });
    const a = fact(3);
    const b = fact(4);
    const [first, second] = await contend(
      db(),
      (tx) => repository.saveProperty(tx, { ...created, facts: [a] }),
      (tx) => repository.saveProperty(tx, { ...created, facts: [b] }),
      // FIX-HOME-003 D11: the save's first statement takes the row lock the other waits on
      (sql) => sql === LOCK_PROPERTY_SQL,
    );
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(false);
    if (second.ok || !isAppError(second.error)) throw new Error('expected an AppError');
    expect(second.error.code).toBe('VERSION_CONFLICT');
    expect(second.error.details).toEqual({ current_version: 2 });
    const stored = await load(created.property.id);
    expect(stored.property.version).toBe(2);
    expect(stored.facts.map((item) => item.id)).toEqual([a.id]);
  });
});
