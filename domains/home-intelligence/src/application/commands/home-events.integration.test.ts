import { randomUUID } from 'node:crypto';

import { readAuditEvents } from '@fixora/platform-audit/testing';
import type { Database, Transaction } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { isAppError } from '@fixora/platform-errors';
import { findRepositoryRoot, loadEventContracts } from '@fixora/platform-events';
import {
  NOOP_TELEMETRY,
  createLogger,
  createMemorySink,
  runWithContext,
} from '@fixora/platform-observability';
import { type Outbox, type OutboxEventInput, createOutbox } from '@fixora/platform-outbox';
import { type OutboxEventRow, readOutboxEvents } from '@fixora/platform-outbox/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  type HomeIntelligenceApplication,
  createHomeIntelligenceApplication,
} from '../../contracts/application.js';
import { geographyRepository } from '../../infrastructure/repositories/geography-repository.js';
import { connectTestDatabase, newId } from '../../infrastructure/repositories/home.test-support.js';

/**
 * FIX-HOME-004 AC-02, AC-03 and AC-05 against a real PostgreSQL (decisions D1, D3, D5, D11): each of
 * the nine property commands, run through the application in one unit of work, writes exactly one
 * outbox row of its mapped type through the real outbox over the repository's contracts, with the
 * property aggregate, the user actor, the correlation of the unit of work and the property's market
 * (the placeholder market once its region covers the ZIP, else null); a failure after the append, a
 * failing append, a payload the contracts refuse or a non-uuid correlation leave no property, audit
 * or outbox row. Fresh ids per test; assertions only over the rows each test created. Needs
 * `DATABASE_URL` (the dedicated test database).
 */

const MARKET = 'acd061c7-60c3-4619-b6e2-c138cbb34abe';
const REGION = 'd5dbcb85-f2c8-48f4-a1b0-90deb6f2d8fd';
const COVERED_ZIP = '77479';
const OUT_OF_AREA_ZIP = '99901';
const address = (postalCode: string) => ({
  line1: '742 Fixture Lane',
  city: 'Houston',
  region_code: 'TX',
  postal_code: postalCode,
  country_code: 'US',
});

const root = findRepositoryRoot(process.cwd());
if (root === undefined) throw new Error('the repository root was not found');
const contracts = loadEventContracts({ repositoryRoot: root });

describe('FIX-HOME-004: the property commands append their events through the outbox', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };
  const logger = createLogger({
    identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
    sink: createMemorySink(),
  });
  const application = (outbox: Outbox = createOutbox({ contracts })): HomeIntelligenceApplication =>
    createHomeIntelligenceApplication({
      database: db(),
      outbox,
      logger,
      telemetry: NOOP_TELEMETRY,
    });

  /** One unit of work with a fresh uuid correlation, as the API pipeline mints it. */
  const unitOfWork = <T>(
    work: (tx: Transaction) => Promise<T>,
    correlationId: string = randomUUID(),
  ): Promise<{ result: T; correlationId: string }> =>
    runWithContext({ correlation_id: correlationId, request_id: randomUUID() }, async () => ({
      result: await db().transaction(work),
      correlationId,
    }));

  const rows = (propertyId: string): Promise<readonly OutboxEventRow[]> =>
    readOutboxEvents(db(), { aggregateId: propertyId });
  const propertyRows = async (
    propertyId: string,
  ): Promise<readonly { n: string; updated_at: Date | null }[]> =>
    (
      await db().transaction((tx) =>
        tx.query<{ n: string; updated_at: Date | null }>(
          'SELECT count(*)::text AS n, max(updated_at) AS updated_at FROM home.properties WHERE id = $1',
          [propertyId],
        ),
      )
    ).rows;
  const codeOf = async (promise: Promise<unknown>): Promise<string> => {
    try {
      await promise;
    } catch (error) {
      return isAppError(error) ? error.code : (error as Error).message;
    }
    return 'resolved';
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

  test('AC-02: each of the nine commands appends exactly one event of its mapped type, in its unit of work', async () => {
    const app = application();
    const userId = newId();
    const householdId = newId();
    const actor = { type: 'user', userId } as const;
    const created = await unitOfWork((tx) =>
      app.commands.createProperty(tx, {
        actor,
        body: { household_id: householdId, address: address(OUT_OF_AREA_ZIP) },
      }),
    );
    const id = created.result.aggregateId;
    expect(created.result.eventType).toBe('fixora.home_intelligence.property_created');

    const on = (propertyId: string) => ({ actor, propertyId });
    const steps: { correlationId: string; type: string; payload: Record<string, unknown> }[] = [];
    const run = async <T extends { aggregateId: string }>(
      work: (tx: Transaction) => Promise<T>,
      type: string,
      payload: Record<string, unknown>,
    ): Promise<T> => {
      const { result, correlationId } = await unitOfWork(work);
      steps.push({ correlationId, type, payload });
      return result;
    };
    await run(
      (tx) =>
        app.commands.updatePropertyAddress(tx, {
          ...on(id),
          body: { expected_version: 1, address: address(OUT_OF_AREA_ZIP) },
        }),
      'fixora.home_intelligence.property_updated',
      { property_version: 2, changed: ['address'], status: { from: 'DRAFT', to: 'DRAFT' } },
    );
    await run(
      (tx) => app.commands.activateProperty(tx, { ...on(id), body: { expected_version: 2 } }),
      'fixora.home_intelligence.property_updated',
      { property_version: 3, changed: ['status'], status: { from: 'DRAFT', to: 'ACTIVE' } },
    );
    const system = await run(
      (tx) =>
        app.commands.addPropertySystem(tx, {
          ...on(id),
          body: { expected_version: 3, category_key: 'heating_cooling' },
        }),
      'fixora.home_intelligence.property_system_added',
      { property_version: 4, fact_status: 'REPORTED', source_type: 'USER_PROVIDED' },
    );
    const systemId = system.data.system.system_id;
    const equipment = await run(
      (tx) =>
        app.commands.addEquipment(tx, {
          ...on(id),
          body: { expected_version: 4, system_id: systemId, category_key: 'furnace' },
        }),
      'fixora.home_intelligence.equipment_added',
      { property_version: 5, system_id: systemId, fact_status: 'REPORTED' },
    );
    const equipmentId = equipment.data.equipment.equipment_id;
    const identified = await run(
      (tx) =>
        app.commands.identifyEquipment(tx, {
          ...on(id),
          equipmentId,
          body: { expected_version: 5, identifier_type: 'serial', value: 'SN-FIXTURE-55021' },
        }),
      'fixora.home_intelligence.equipment_identified',
      {
        property_version: 6,
        equipment_id: equipmentId,
        identifier_type: 'serial',
        superseded_fact_id: null,
      },
    );
    await run(
      (tx) =>
        app.commands.identifyEquipment(tx, {
          ...on(id),
          equipmentId,
          body: { expected_version: 6, identifier_type: 'serial', value: 'SN-FIXTURE-55022' },
        }),
      'fixora.home_intelligence.equipment_identified',
      { property_version: 7, superseded_fact_id: identified.data.fact.fact_id },
    );
    await run(
      (tx) =>
        app.commands.disputePropertyFact(tx, {
          ...on(id),
          factId: system.data.fact.fact_id,
          body: { expected_version: 7 },
        }),
      'fixora.home_intelligence.property_fact_disputed',
      {
        property_version: 8,
        fact_id: system.data.fact.fact_id,
        subject: { type: 'system', id: systemId },
        attribute: 'category',
        previous_status: 'REPORTED',
        fact_status: 'DISPUTED',
      },
    );
    await run(
      (tx) =>
        app.commands.supersedePropertyFact(tx, {
          ...on(id),
          factId: equipment.data.fact.fact_id,
          body: { expected_version: 8, value: 'air_handler' },
        }),
      'fixora.home_intelligence.property_fact_superseded',
      {
        property_version: 9,
        superseded_fact_id: equipment.data.fact.fact_id,
        previous_status: 'REPORTED',
        successor_status: 'REPORTED',
        source_type: 'USER_PROVIDED',
        subject: { type: 'equipment', id: equipmentId },
        attribute: 'category',
      },
    );
    await run(
      (tx) => app.commands.archiveProperty(tx, { ...on(id), body: { expected_version: 9 } }),
      'fixora.home_intelligence.property_updated',
      { property_version: 10, changed: ['status'], status: { from: 'ACTIVE', to: 'ARCHIVED' } },
    );

    const stored = await rows(id);
    expect(stored).toHaveLength(10);
    const [first, ...rest] = stored;
    expect(first).toMatchObject({
      event_type: 'fixora.home_intelligence.property_created',
      event_version: 1,
      aggregate_type: 'Property',
      aggregate_id: id,
      actor_type: 'user',
      actor_id: userId,
      market_id: null,
      correlation_id: created.correlationId,
      causation_id: null,
      payload_json: {
        property_id: id,
        property_version: 1,
        household_id: householdId,
        created_by_user_id: userId,
        status: 'DRAFT',
      },
      metadata_json: {
        producer: 'home-intelligence',
        schema: 'fixora.home_intelligence.property_created.v1',
      },
    });
    expect(rest.map((row) => row.event_type)).toEqual(steps.map((step) => step.type));
    rest.forEach((row, index) => {
      const step = steps[index];
      expect(row.correlation_id).toBe(step?.correlationId);
      expect(row.payload_json).toMatchObject({ property_id: id, ...step?.payload });
      expect([row.aggregate_type, row.actor_type, row.actor_id, row.market_id]).toEqual([
        'Property',
        'user',
        userId,
        null,
      ]);
    });
    // every payload is a closed set of identifiers, statuses and keys: no value leaked
    // a random identifier can hold the same five digits by chance, so identifiers are taken out first
    const text = JSON.stringify(stored.map((row) => row.payload_json)).replace(
      /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{32,}/gi,
      '<id>',
    );
    for (const needle of [
      'SN-FIXTURE',
      'Fixture Lane',
      'Houston',
      OUT_OF_AREA_ZIP,
      'air_handler',
      'furnace',
    ]) {
      expect(text).not.toContain(needle);
    }
  });

  test('AC-02: the envelope carries the market the address resolves to once its region covers the ZIP; occurred_at is the saved instant', async () => {
    const app = application();
    const userId = newId();
    await db().transaction((tx) =>
      geographyRepository.replaceCoverage(tx, REGION, [COVERED_ZIP], { type: 'user', id: userId }),
    );
    try {
      const created = await unitOfWork((tx) =>
        app.commands.createProperty(tx, {
          actor: { type: 'user', userId },
          body: { household_id: newId(), address: address(COVERED_ZIP) },
        }),
      );
      const id = created.result.aggregateId;
      expect(created.result.marketId).toBe(MARKET);
      const [row] = await rows(id);
      expect(row?.market_id).toBe(MARKET);
      // the outbox stores milliseconds and the driver reads the row's microsecond instant (the
      // transaction's now()) at millisecond precision, so the two agree
      const [property] = await propertyRows(id);
      expect(property?.updated_at).toBeInstanceOf(Date);
      expect(row?.occurred_at.getTime()).toBe(property?.updated_at?.getTime());
      // the address command re-resolves: an out-of-area address clears the market on the event
      const moved = await unitOfWork((tx) =>
        app.commands.updatePropertyAddress(tx, {
          actor: { type: 'user', userId },
          propertyId: id,
          body: { expected_version: 1, address: address(OUT_OF_AREA_ZIP) },
        }),
      );
      expect(moved.result.marketId).toBeNull();
      expect((await rows(id)).map((item) => item.market_id)).toEqual([MARKET, null]);
    } finally {
      await db().transaction((tx) =>
        geographyRepository.replaceCoverage(tx, REGION, [], { type: 'user', id: userId }),
      );
    }
  });

  test('AC-03: a failure after the append rolls the state, the audit row and the event back', async () => {
    const app = application();
    const userId = newId();
    const householdId = newId();
    let propertyId = '';
    const outcome = await codeOf(
      unitOfWork(async (tx) => {
        const created = await app.commands.createProperty(tx, {
          actor: { type: 'user', userId },
          body: { household_id: householdId, address: null },
        });
        propertyId = created.aggregateId;
        throw new Error('the request failed after the append');
      }),
    );
    expect(outcome).toBe('the request failed after the append');
    expect(propertyId).not.toBe('');
    expect((await propertyRows(propertyId))[0]?.n).toBe('0');
    expect(await rows(propertyId)).toEqual([]);
    expect(await readAuditEvents(db(), { actorId: userId })).toEqual([]);
  });

  test('AC-03: a failing append rolls the state change back; a payload the contracts refuse is refused before any statement', async () => {
    const userId = newId();
    const down: Outbox = {
      append: () => Promise.reject(new Error('outbox unavailable')),
    };
    let propertyId = '';
    const failing = application(down);
    expect(
      await codeOf(
        unitOfWork(async (tx) => {
          const promise = failing.commands.createProperty(tx, {
            actor: { type: 'user', userId },
            body: { household_id: newId(), address: null },
          });
          return promise;
        }),
      ),
    ).toBe('outbox unavailable');

    const real = createOutbox({ contracts });
    const tampering: Outbox = {
      append: (tx: Transaction, input: OutboxEventInput) =>
        real.append(tx, { ...input, payload: { ...input.payload, serial: 'SN-LEAK' } }),
    };
    const refused = application(tampering);
    const household = newId();
    expect(
      await codeOf(
        unitOfWork(async (tx) => {
          const created = await refused.commands.createProperty(tx, {
            actor: { type: 'user', userId },
            body: { household_id: household, address: null },
          });
          propertyId = created.aggregateId;
          return created;
        }),
      ),
    ).toBe('EVENT_CONTRACT_VIOLATION');
    const count = await db().transaction((tx) =>
      tx.query<{ n: string }>(
        'SELECT count(*)::text AS n FROM home.properties WHERE household_id = $1',
        [household],
      ),
    );
    expect(count.rows[0]?.n).toBe('0');
    expect(await readAuditEvents(db(), { actorId: userId })).toEqual([]);
    expect(propertyId).toBe('');
  });

  test('a unit of work without a uuid correlation cannot append, so the command fails and writes nothing', async () => {
    const app = application();
    const userId = newId();
    const household = newId();
    expect(
      await codeOf(
        unitOfWork(
          (tx) =>
            app.commands.createProperty(tx, {
              actor: { type: 'user', userId },
              body: { household_id: household, address: null },
            }),
          'corr-not-a-uuid',
        ),
      ),
    ).toBe('EVENT_CONTRACT_VIOLATION');
    const count = await db().transaction((tx) =>
      tx.query<{ n: string }>(
        'SELECT count(*)::text AS n FROM home.properties WHERE household_id = $1',
        [household],
      ),
    );
    expect(count.rows[0]?.n).toBe('0');
  });
});
