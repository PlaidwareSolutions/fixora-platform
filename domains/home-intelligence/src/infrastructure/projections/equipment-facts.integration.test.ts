import { randomUUID } from 'node:crypto';

import type { EventEnvelope } from '@fixora/event-types';
import type { Database, QueryRow, Transaction } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { findRepositoryRoot, loadEventContracts, systemActorId } from '@fixora/platform-events';
import { consumeOnce } from '@fixora/platform-idempotency';
import {
  NOOP_TELEMETRY,
  createLogger,
  createMemorySink,
  runWithContext,
} from '@fixora/platform-observability';
import { createOutbox } from '@fixora/platform-outbox';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { createHomeIntelligenceApplication } from '../../contracts/application.js';
import { confirmFact } from '../../domain/state-machines/fact-operations.js';
import { propertyRepository } from '../repositories/property-repository.js';
import { connectTestDatabase, newId, rejection } from '../repositories/home.test-support.js';
import {
  EQUIPMENT_FACT_AUDIT_ACTIONS,
  PART_INSTALLED_EQUIPMENT_FACTS_CONSUMER,
  createEquipmentFactConsumer,
} from './equipment-fact-consumer.js';
import {
  SERVICE_REQUESTED_CONSUMER,
  createServiceHistoryConsumers,
} from './service-history-consumers.js';

/**
 * FIX-SVC-008 Part A on a real PostgreSQL (plan D-6 to D-10, D-12 to D-14; FIX-HOME-008 Part 2): the
 * consumer `home-intelligence.part-installed-equipment-facts` through `consumeOnce` over properties
 * built by the Home commands. A version 2 part naming an equipment of the linked property writes
 * `TECHNICIAN_CONFIRMED` facts with the technician as actor, the work order as source reference and
 * the installed instant as observed time, one `PROPERTY_FACT_CONFIRMED` each; the supersession rule
 * of OD-W7-22 A; what writes no fact and what reaches a person; duplicate, concurrent and
 * out-of-order delivery; no make, model or serial in a log line, an audit row or an error. Needs
 * `DATABASE_URL` (the dedicated test database).
 */

const root = findRepositoryRoot(process.cwd());
if (root === undefined) throw new Error('the repository root was not found');
const contracts = loadEventContracts({ repositoryRoot: root });

let database: Database | undefined;
let admin: DatabaseTestAdmin | undefined;
const db = (): Database => {
  if (database === undefined) throw new Error('database not initialised');
  return database;
};
const rows = <Row extends QueryRow>(text: string, params: readonly (string | null)[] = []) =>
  db().transaction(async (tx) => (await tx.query<Row>(text, params)).rows);

const sink = createMemorySink();
const logger = createLogger({
  identity: { service_name: 'fixora-worker', service_version: 'test', environment: 'development' },
  sink,
  level: 'debug',
});
const outbox = createOutbox({ contracts });
const factConsumer = createEquipmentFactConsumer({ outbox, logger, telemetry: NOOP_TELEMETRY });
const linkConsumer = createServiceHistoryConsumers().find(
  (c) => c.name === SERVICE_REQUESTED_CONSUMER,
);
const CONSUMER_ID = systemActorId(PART_INSTALLED_EQUIPMENT_FACTS_CONSUMER);

const unitOfWork = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
  runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
    db().transaction(work),
  );
/** One delivery through the platform marker: the handler's effect, or `skipped` for a duplicate. */
const deliver = async (event: EventEnvelope) => {
  const outcome = await unitOfWork((tx) =>
    consumeOnce(tx, { consumer: factConsumer.name, event }, (handlerTx) =>
      factConsumer.handle(handlerTx, event),
    ),
  );
  return outcome.outcome === 'duplicate' ? 'skipped' : outcome.result;
};
/** The handler alone, as a delivery whose platform marker is gone reaches it. */
const markerless = (event: EventEnvelope) => unitOfWork((tx) => factConsumer.handle(tx, event));

const TECHNICIAN = newId(); // the technician's internal user id (the envelope actor)
const HOMEOWNER = newId();
const INSTALLED_AT = '2026-11-28T10:30:00.000Z';

function envelope(
  eventType: string,
  version: number,
  payload: Record<string, unknown>,
  actorId = TECHNICIAN,
): EventEnvelope {
  return {
    event_id: newId(),
    event_type: eventType,
    event_version: version,
    aggregate_type: 'InstalledPart',
    aggregate_id: newId(),
    occurred_at: INSTALLED_AT,
    recorded_at: INSTALLED_AT,
    actor_type: 'user',
    actor_id: actorId,
    market_id: null,
    correlation_id: newId(),
    causation_id: null,
    payload,
    metadata: { schema_version: version },
  } as unknown as EventEnvelope;
}

interface Home {
  readonly propertyId: string;
  readonly equipmentId: string;
  readonly otherEquipmentId: string;
  version: number;
}

const app = () =>
  createHomeIntelligenceApplication({
    database: db(),
    outbox,
    logger,
    telemetry: NOOP_TELEMETRY,
  });
const asHomeowner = { type: 'user' as const, userId: HOMEOWNER };

/** A property with one system and two equipment items, built by the Home commands. */
async function newHome(): Promise<Home> {
  const commands = app().commands;
  const created = await unitOfWork((tx) =>
    commands.createProperty(tx, { actor: asHomeowner, body: { household_id: newId() } }),
  );
  const propertyId = created.aggregateId;
  const system = await unitOfWork((tx) =>
    commands.addPropertySystem(tx, {
      actor: asHomeowner,
      propertyId,
      body: { expected_version: 1, category_key: 'heating_cooling' },
    }),
  );
  const systemId = system.data.system.system_id;
  const first = await unitOfWork((tx) =>
    commands.addEquipment(tx, {
      actor: asHomeowner,
      propertyId,
      body: { expected_version: 2, system_id: systemId, category_key: 'furnace' },
    }),
  );
  const second = await unitOfWork((tx) =>
    commands.addEquipment(tx, {
      actor: asHomeowner,
      propertyId,
      body: { expected_version: 3, system_id: systemId, category_key: 'furnace' },
    }),
  );
  return {
    propertyId,
    equipmentId: first.data.equipment.equipment_id,
    otherEquipmentId: second.data.equipment.equipment_id,
    version: 4,
  };
}

/** The homeowner's own reported identifier (USER_PROVIDED, REPORTED). */
async function homeownerIdentifies(home: Home, type: 'model' | 'serial', value: string) {
  await unitOfWork((tx) =>
    app().commands.identifyEquipment(tx, {
      actor: asHomeowner,
      propertyId: home.propertyId,
      equipmentId: home.equipmentId,
      body: { expected_version: home.version, identifier_type: type, value },
    }),
  );
  home.version += 1;
}

/** Links a new request to the property through the FIX-HOME-008 consumer; returns the request id. */
async function link(propertyId: string): Promise<string> {
  if (linkConsumer === undefined) throw new Error('no link consumer');
  const requestId = newId();
  const event = envelope('fixora.marketplace_fulfillment.service_requested', 1, {
    service_request_id: requestId,
    requester_user_id: HOMEOWNER,
    property_id: propertyId,
    diagnostic_case_id: newId(),
    trade_code: 'HVAC',
    service_region_id: null,
    state: 'CREATED',
    requested_at: '2026-11-27T09:00:00.000Z',
  });
  await unitOfWork((tx) => linkConsumer.handle(tx, event));
  return requestId;
}

interface PartFields {
  readonly requestId: string;
  readonly workOrderId?: string;
  readonly partId?: string;
  readonly equipmentId: string | null;
  readonly manufacturer?: string | null;
  readonly model?: string | null;
  readonly serial?: string | null;
  readonly supersedes?: string | null;
}

/** A `PART_INSTALLED` version 2 envelope as Service Execution publishes it. */
function part(fields: PartFields): EventEnvelope {
  return envelope('fixora.service_execution.part_installed', 2, {
    installed_part_id: fields.partId ?? newId(),
    work_order_id: fields.workOrderId ?? newId(),
    work_task_id: null,
    quantity: 1,
    technician_id: newId(),
    installed_at: INSTALLED_AT,
    supersedes_installed_part_id: fields.supersedes ?? null,
    service_request_id: fields.requestId,
    equipment_id: fields.equipmentId,
    manufacturer: fields.manufacturer === undefined ? 'Example Heating Co' : fields.manufacturer,
    model_number: fields.model === undefined ? 'EXM-40-T' : fields.model,
    serial_number: fields.serial === undefined ? 'SN-EXAMPLE-0001' : fields.serial,
  });
}

const partIdOf = (event: EventEnvelope) =>
  (event.payload as { installed_part_id: string }).installed_part_id;
const workOrderOf = (event: EventEnvelope) =>
  (event.payload as { work_order_id: string }).work_order_id;

interface FactRow extends QueryRow {
  readonly id: string;
  readonly attribute: string;
  readonly status: string;
  readonly value: unknown;
  readonly source_type: string;
  readonly asserted: string;
  readonly created_by_type: string;
  readonly created_by_id: string;
  readonly source_reference: string | null;
  readonly observed_at: Date;
  readonly supersedes_fact_id: string | null;
  readonly identifier: string | null;
}

/** Every fact of an equipment item with its provenance and identifier, in recording order. */
const factsOf = (equipmentId: string) =>
  rows<FactRow>(
    `SELECT f.id, f.attribute, f.status, f.value, p.source_type, p.status AS asserted,
            p.created_by_type, p.created_by_id, p.source_reference, p.observed_at,
            p.supersedes_fact_id, i.value AS identifier
       FROM home.facts f JOIN home.fact_provenance p ON p.fact_id = f.id
       LEFT JOIN home.equipment_identifiers i ON i.fact_id = f.id
      WHERE f.equipment_id = $1 AND f.attribute <> 'category'
      ORDER BY p.seq`,
    [equipmentId],
  );
const current = async (equipmentId: string) =>
  (await factsOf(equipmentId)).filter((fact) => fact.status !== 'SUPERSEDED');

interface LedgerRow extends QueryRow {
  readonly outcome: string;
  readonly reason_code: string | null;
  readonly manufacturer_fact_id: string | null;
  readonly model_fact_id: string | null;
  readonly serial_fact_id: string | null;
  readonly recorded_by: string;
  readonly event_version: number;
}
const ledgerOf = async (partId: string) =>
  (
    await rows<LedgerRow>(
      `SELECT outcome, reason_code, manufacturer_fact_id, model_fact_id, serial_fact_id, recorded_by,
              event_version
         FROM home.part_equipment_fact_records WHERE installed_part_id = $1`,
      [partId],
    )
  )[0];

/** The consumer's audit rows naming a part (in `after_summary`), in recording order. */
const auditsOf = async (partId: string) =>
  (await readAuditEvents(db(), { actorId: CONSUMER_ID })).filter(
    (row) =>
      (row.after_summary as { installed_part_id?: string } | null)?.installed_part_id === partId,
  );

const confirmedEvents = async (propertyId: string) =>
  (await readOutboxEvents(db(), { aggregateId: propertyId })).filter(
    (row) => row.event_type === 'fixora.home_intelligence.property_fact_confirmed',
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

describe('FIX-SVC-008: technician-confirmed equipment facts (FIX-HOME-008 Part 2)', () => {
  test('the consumer reads PART_INSTALLED versions 1 and 2 under its registered actor', () => {
    expect(factConsumer.name).toBe('home-intelligence.part-installed-equipment-facts');
    expect(factConsumer.eventType).toBe('fixora.service_execution.part_installed');
    expect([...factConsumer.versions]).toEqual([1, 2]);
  });

  test('AC-4: a version 2 part naming an equipment of the linked property writes TECHNICIAN_CONFIRMED facts with their provenance and one PROPERTY_FACT_CONFIRMED each', async () => {
    const home = await newHome();
    const requestId = await link(home.propertyId);
    const event = part({ requestId, equipmentId: home.equipmentId });
    expect(await deliver(event)).toBe('applied');

    const facts = await factsOf(home.equipmentId);
    expect(facts.map((f) => [f.attribute, f.status, f.source_type, f.asserted])).toEqual([
      ['manufacturer', 'TECHNICIAN_CONFIRMED', 'TECHNICIAN_CONFIRMED', 'TECHNICIAN_CONFIRMED'],
      ['identifier.model', 'TECHNICIAN_CONFIRMED', 'TECHNICIAN_CONFIRMED', 'TECHNICIAN_CONFIRMED'],
      ['identifier.serial', 'TECHNICIAN_CONFIRMED', 'TECHNICIAN_CONFIRMED', 'TECHNICIAN_CONFIRMED'],
    ]);
    expect(facts.map((f) => f.value ?? f.identifier)).toEqual([
      'Example Heating Co',
      'EXM-40-T',
      'SN-EXAMPLE-0001',
    ]);
    for (const fact of facts) {
      // OD-W7-22 A: the technician is the actor; the work order is the source reference
      expect(fact.created_by_type).toBe('user');
      expect(fact.created_by_id).toBe(TECHNICIAN);
      expect(fact.source_reference).toBe(`work_order:${workOrderOf(event)}`);
      expect(fact.observed_at.toISOString()).toBe(INSTALLED_AT);
      expect(fact.supersedes_fact_id).toBeNull();
    }
    // the ledger names the consumer as the recording mechanism and the facts it wrote
    expect(await ledgerOf(partIdOf(event))).toEqual({
      outcome: 'APPLIED',
      reason_code: null,
      manufacturer_fact_id: facts[0]?.id,
      model_fact_id: facts[1]?.id,
      serial_fact_id: facts[2]?.id,
      recorded_by: CONSUMER_ID,
      event_version: 2,
    });
    const events = await confirmedEvents(home.propertyId);
    expect(events).toHaveLength(3);
    for (const [index, row] of events.entries()) {
      expect(row.actor_type).toBe('user');
      expect(row.actor_id).toBe(TECHNICIAN);
      expect(row.payload_json).toMatchObject({
        fact_id: facts[index]?.id,
        fact_status: 'TECHNICIAN_CONFIRMED',
        source_type: 'TECHNICIAN_CONFIRMED',
        subject: { type: 'equipment', id: home.equipmentId },
        superseded_fact_id: null,
        previous_status: null,
      });
    }
    const audits = await auditsOf(partIdOf(event));
    expect(audits.map((a) => [a.action, a.actor_type, a.resource_type])).toEqual([
      [EQUIPMENT_FACT_AUDIT_ACTIONS.confirm, 'system', 'property'],
    ]);
  });

  test('AC-4, D-8: a homeowner REPORTED identifier is superseded by the technician and stays readable; the same value is a confirmation', async () => {
    const home = await newHome();
    await homeownerIdentifies(home, 'serial', 'SN-HOMEOWNER-OLD');
    await homeownerIdentifies(home, 'model', 'EXM-40-T');
    const requestId = await link(home.propertyId);
    expect(await deliver(part({ requestId, equipmentId: home.equipmentId }))).toBe('applied');

    const facts = await factsOf(home.equipmentId);
    const reportedSerial = facts.find((f) => f.identifier === 'SN-HOMEOWNER-OLD');
    const reportedModel = facts.find(
      (f) => f.attribute === 'identifier.model' && f.asserted === 'REPORTED',
    );
    expect(reportedSerial?.status).toBe('SUPERSEDED');
    expect(reportedModel?.status).toBe('SUPERSEDED');
    const now = await current(home.equipmentId);
    expect(now.map((f) => [f.attribute, f.status, f.value ?? f.identifier])).toEqual([
      ['manufacturer', 'TECHNICIAN_CONFIRMED', 'Example Heating Co'],
      ['identifier.model', 'TECHNICIAN_CONFIRMED', 'EXM-40-T'],
      ['identifier.serial', 'TECHNICIAN_CONFIRMED', 'SN-EXAMPLE-0001'],
    ]);
    expect(now.find((f) => f.attribute === 'identifier.serial')?.supersedes_fact_id).toBe(
      reportedSerial?.id,
    );
    const events = await confirmedEvents(home.propertyId);
    expect(
      events.map((e) => {
        const p = e.payload_json as {
          superseded_fact_id: string | null;
          previous_status: string | null;
        };
        return [p.superseded_fact_id, p.previous_status];
      }),
    ).toEqual([
      [null, null],
      [reportedModel?.id, 'REPORTED'],
      [reportedSerial?.id, 'REPORTED'],
    ]);
  });

  test('OD-W7-22 A: a technician-confirmed fact is never superseded by another technician confirmation without a person; the same value writes nothing', async () => {
    const home = await newHome();
    const requestId = await link(home.propertyId);
    await deliver(part({ requestId, equipmentId: home.equipmentId }));
    const before = await factsOf(home.equipmentId);

    const differs = part({ requestId, equipmentId: home.equipmentId, serial: 'SN-OTHER-0002' });
    expect(await deliver(differs)).toBe('skipped');
    expect(await factsOf(home.equipmentId)).toEqual(before);
    expect(await ledgerOf(partIdOf(differs))).toMatchObject({
      outcome: 'NEEDS_PERSON',
      reason_code: 'CONFIRMED_FACT_DIFFERS',
      serial_fact_id: null,
    });
    const audits = await auditsOf(partIdOf(differs));
    expect(audits.map((a) => [a.action, a.reason, a.resource_type, a.resource_id])).toEqual([
      [
        EQUIPMENT_FACT_AUDIT_ACTIONS.needsPerson,
        'CONFIRMED_FACT_DIFFERS',
        'installed_part',
        partIdOf(differs),
      ],
    ]);

    const same = part({ requestId, equipmentId: home.equipmentId });
    expect(await deliver(same)).toBe('skipped');
    expect(await factsOf(home.equipmentId)).toEqual(before);
    expect(await ledgerOf(partIdOf(same))).toMatchObject({
      outcome: 'NO_FACT',
      reason_code: 'ALREADY_CONFIRMED',
    });
    expect(await auditsOf(partIdOf(same))).toEqual([]);
    expect(await confirmedEvents(home.propertyId)).toHaveLength(3);
  });

  test("D-8, D-9: the producer's correction supersedes its predecessor's fact, and both delivery orders end with the same facts", async () => {
    const run = async (order: 'predecessor-first' | 'correction-first') => {
      const home = await newHome();
      const requestId = await link(home.propertyId);
      const workOrderId = newId();
      const first = part({ requestId, workOrderId, equipmentId: home.equipmentId });
      const correction = part({
        requestId,
        workOrderId,
        equipmentId: home.equipmentId,
        serial: 'SN-CORRECTED-0003',
        supersedes: partIdOf(first),
      });
      if (order === 'correction-first') {
        // the correction waits for the part it corrects: retried, nothing written
        expect(await rejection(deliver(correction))).toBeInstanceOf(Error);
        expect(await factsOf(home.equipmentId)).toEqual([]);
        expect(await ledgerOf(partIdOf(correction))).toBeUndefined();
      }
      expect(await deliver(first)).toBe('applied');
      expect(await deliver(correction)).toBe('applied');
      const facts = await factsOf(home.equipmentId);
      const serials = facts.filter((f) => f.attribute === 'identifier.serial');
      expect(serials.map((f) => [f.identifier, f.status])).toEqual([
        ['SN-EXAMPLE-0001', 'SUPERSEDED'],
        ['SN-CORRECTED-0003', 'TECHNICIAN_CONFIRMED'],
      ]);
      expect(serials[1]?.supersedes_fact_id).toBe(serials[0]?.id);
      // the unchanged make and model are not confirmed twice
      expect(facts.filter((f) => f.attribute !== 'identifier.serial')).toHaveLength(2);
      return (await current(home.equipmentId)).map((f) => [f.attribute, f.value ?? f.identifier]);
    };
    expect(await run('correction-first')).toEqual(await run('predecessor-first'));
  });

  test('AC-5: version 1, no equipment and no identifiers write no fact and are acknowledged', async () => {
    const home = await newHome();
    const requestId = await link(home.propertyId);
    const v1 = envelope('fixora.service_execution.part_installed', 1, {
      installed_part_id: newId(),
      work_order_id: newId(),
      work_task_id: null,
      quantity: 1,
      technician_id: newId(),
      installed_at: INSTALLED_AT,
      supersedes_installed_part_id: null,
    });
    const noEquipment = part({ requestId, equipmentId: null });
    const noIdentifiers = part({
      requestId,
      equipmentId: home.equipmentId,
      manufacturer: null,
      model: null,
      serial: null,
    });
    for (const [event, reason] of [
      [v1, 'VERSION_1'],
      [noEquipment, 'NO_EQUIPMENT'],
      [noIdentifiers, 'NO_IDENTIFIERS'],
    ] as const) {
      expect(await deliver(event), reason).toBe('skipped');
      expect(await ledgerOf(partIdOf(event)), reason).toMatchObject({
        outcome: 'NO_FACT',
        reason_code: reason,
      });
      expect(await auditsOf(partIdOf(event)), reason).toEqual([]);
    }
    expect(await factsOf(home.equipmentId)).toEqual([]);
    expect(await confirmedEvents(home.propertyId)).toEqual([]);
  });

  test("AC-5: another property's equipment, an unknown equipment and an archived property write no fact and reach a person", async () => {
    const home = await newHome();
    const other = await newHome();
    const requestId = await link(home.propertyId);
    const foreign = part({ requestId, equipmentId: other.equipmentId });
    const unknown = part({ requestId, equipmentId: newId() });
    for (const event of [foreign, unknown]) {
      expect(await deliver(event)).toBe('skipped');
      expect(await ledgerOf(partIdOf(event))).toMatchObject({
        outcome: 'NEEDS_PERSON',
        reason_code: 'EQUIPMENT_NOT_OF_PROPERTY',
      });
      expect((await auditsOf(partIdOf(event))).map((a) => [a.action, a.reason])).toEqual([
        [EQUIPMENT_FACT_AUDIT_ACTIONS.needsPerson, 'EQUIPMENT_NOT_OF_PROPERTY'],
      ]);
    }
    expect(await factsOf(home.equipmentId)).toEqual([]);
    expect(await factsOf(other.equipmentId)).toEqual([]);

    const archived = await newHome();
    const archivedRequest = await link(archived.propertyId);
    await unitOfWork((tx) =>
      app().commands.archiveProperty(tx, {
        actor: asHomeowner,
        propertyId: archived.propertyId,
        body: { expected_version: archived.version },
      }),
    );
    const late = part({ requestId: archivedRequest, equipmentId: archived.equipmentId });
    expect(await deliver(late)).toBe('skipped');
    expect(await ledgerOf(partIdOf(late))).toMatchObject({
      outcome: 'NEEDS_PERSON',
      reason_code: 'PROPERTY_ARCHIVED',
    });
    expect(await factsOf(archived.equipmentId)).toEqual([]);
  });

  test('D-10: a request with no link yet throws and writes nothing (retried, then recorded for an operator)', async () => {
    const home = await newHome();
    const event = part({ requestId: newId(), equipmentId: home.equipmentId });
    expect(await rejection(deliver(event))).toBeInstanceOf(Error);
    expect(await ledgerOf(partIdOf(event))).toBeUndefined();
    expect(await factsOf(home.equipmentId)).toEqual([]);
    expect(await auditsOf(partIdOf(event))).toEqual([]);
  });

  test('D-10: a value Home cannot store reaches a person; the other identifiers are written', async () => {
    const home = await newHome();
    const requestId = await link(home.propertyId);
    const event = part({ requestId, equipmentId: home.equipmentId, serial: 'S'.repeat(150) });
    expect(await deliver(event)).toBe('applied');
    expect((await current(home.equipmentId)).map((f) => f.attribute)).toEqual([
      'manufacturer',
      'identifier.model',
    ]);
    expect(await ledgerOf(partIdOf(event))).toMatchObject({
      outcome: 'NEEDS_PERSON',
      reason_code: 'VALUE_NOT_STORABLE',
      serial_fact_id: null,
    });
    // both rows are written in one transaction (same instant): compared as a set
    expect((await auditsOf(partIdOf(event))).map((a) => a.action).sort()).toEqual(
      [EQUIPMENT_FACT_AUDIT_ACTIONS.confirm, EQUIPMENT_FACT_AUDIT_ACTIONS.needsPerson].sort(),
    );
  });

  test('D-10: a correction that moves to another equipment keeps its predecessor facts and reaches a person', async () => {
    const home = await newHome();
    const requestId = await link(home.propertyId);
    const workOrderId = newId();
    const first = part({ requestId, workOrderId, equipmentId: home.equipmentId });
    await deliver(first);
    const moved = part({
      requestId,
      workOrderId,
      equipmentId: home.otherEquipmentId,
      supersedes: partIdOf(first),
    });
    expect(await deliver(moved)).toBe('applied');
    expect(await current(home.equipmentId)).toHaveLength(3);
    expect(await current(home.otherEquipmentId)).toHaveLength(3);
    expect(await ledgerOf(partIdOf(moved))).toMatchObject({
      outcome: 'NEEDS_PERSON',
      reason_code: 'CORRECTION_EQUIPMENT_CHANGED',
    });
  });

  test('review MINOR-1: a correction that clears a value its predecessor holds reaches a person and leaves the fact unchanged', async () => {
    const home = await newHome();
    const requestId = await link(home.propertyId);
    const workOrderId = newId();
    const first = part({ requestId, workOrderId, equipmentId: home.equipmentId });
    await deliver(first);
    const before = await current(home.equipmentId);
    const cleared = part({
      requestId,
      workOrderId,
      equipmentId: home.equipmentId,
      serial: null,
      supersedes: partIdOf(first),
    });
    expect(await deliver(cleared)).toBe('skipped');
    expect(await ledgerOf(partIdOf(cleared))).toMatchObject({
      outcome: 'NEEDS_PERSON',
      reason_code: 'CORRECTION_IDENTIFIER_CLEARED',
    });
    expect(await current(home.equipmentId)).toEqual(before);
    // a correction that states nothing at all reaches a person the same way
    const empty = part({
      requestId,
      workOrderId,
      equipmentId: home.equipmentId,
      manufacturer: null,
      model: null,
      serial: null,
      supersedes: partIdOf(cleared),
    });
    expect(await deliver(empty)).toBe('skipped');
    expect(await ledgerOf(partIdOf(empty))).toMatchObject({
      outcome: 'NEEDS_PERSON',
      reason_code: 'CORRECTION_IDENTIFIER_CLEARED',
    });
  });

  test('review MINOR-2: the correction exception carries down a chain P1 -> P2 -> P3 of the same work order', async () => {
    const home = await newHome();
    const requestId = await link(home.propertyId);
    const workOrderId = newId();
    const p1 = part({ requestId, workOrderId, equipmentId: home.equipmentId });
    await deliver(p1);
    // P2 corrects only the model: the serial is unchanged, held by P1's fact
    const p2 = part({
      requestId,
      workOrderId,
      equipmentId: home.equipmentId,
      model: 'EXM-40-T2',
      supersedes: partIdOf(p1),
    });
    expect(await deliver(p2)).toBe('applied');
    // P3 corrects the serial P1 recorded and P2 carried unchanged
    const p3 = part({
      requestId,
      workOrderId,
      equipmentId: home.equipmentId,
      model: 'EXM-40-T2',
      serial: 'SN-THIRD-0003',
      supersedes: partIdOf(p2),
    });
    expect(await deliver(p3)).toBe('applied');
    expect(await ledgerOf(partIdOf(p3))).toMatchObject({ outcome: 'APPLIED', reason_code: null });
    expect(
      (await current(home.equipmentId)).map((f) => [f.attribute, f.value ?? f.identifier]),
    ).toEqual([
      ['manufacturer', 'Example Heating Co'],
      ['identifier.model', 'EXM-40-T2'],
      ['identifier.serial', 'SN-THIRD-0003'],
    ]);
  });

  test("review MAJOR-A: another job's technician-confirmed fact found unchanged and then corrected reaches a person and stays current", async () => {
    const home = await newHome();
    const requestId = await link(home.propertyId);
    // job A confirms the serial
    await deliver(part({ requestId, equipmentId: home.equipmentId }));
    const confirmedByA = (await current(home.equipmentId)).find(
      (f) => f.attribute === 'identifier.serial',
    );
    // job B: P1 states the same values (found unchanged), P2 corrects P1's serial
    const workOrderB = newId();
    const p1 = part({ requestId, workOrderId: workOrderB, equipmentId: home.equipmentId });
    expect(await deliver(p1)).toBe('skipped');
    const p2 = part({
      requestId,
      workOrderId: workOrderB,
      equipmentId: home.equipmentId,
      serial: 'SN-JOB-B-CORRECTED',
      supersedes: partIdOf(p1),
    });
    expect(await deliver(p2)).toBe('skipped');
    expect(await ledgerOf(partIdOf(p2))).toMatchObject({
      outcome: 'NEEDS_PERSON',
      reason_code: 'CONFIRMED_FACT_DIFFERS',
    });
    const serial = (await current(home.equipmentId)).find(
      (f) => f.attribute === 'identifier.serial',
    );
    expect(serial?.id).toBe(confirmedByA?.id);
    expect(serial?.identifier).toBe('SN-EXAMPLE-0001');
  });

  test('review MAJOR-A: a human-reviewed fact found unchanged and then corrected reaches a person and stays current', async () => {
    const home = await newHome();
    await homeownerIdentifies(home, 'serial', 'SN-REVIEWED-1');
    // a person reviews the homeowner's serial (HUMAN_REVIEWED), through the FIX-HOME-003 operation
    await unitOfWork(async (tx) => {
      const loaded = await propertyRepository.loadProperty(tx, home.propertyId);
      if (loaded === undefined) throw new Error('no property');
      const reported = loaded.facts.find(
        (f) => f.attribute === 'identifier.serial' && f.status !== 'SUPERSEDED',
      );
      if (reported === undefined) throw new Error('no serial');
      const result = confirmFact(
        loaded,
        {
          factId: reported.id,
          successorId: newId(),
          sourceType: 'HUMAN_REVIEWED',
          observedAt: new Date(INSTALLED_AT),
        },
        { type: 'user', id: newId() },
      );
      await propertyRepository.saveProperty(tx, result.state);
    });
    const reviewed = (await current(home.equipmentId)).find(
      (f) => f.attribute === 'identifier.serial',
    );
    expect(reviewed?.status).toBe('HUMAN_REVIEWED');
    const requestId = await link(home.propertyId);
    const workOrderId = newId();
    const p1 = part({
      requestId,
      workOrderId,
      equipmentId: home.equipmentId,
      serial: 'SN-REVIEWED-1',
    });
    await deliver(p1);
    const p2 = part({
      requestId,
      workOrderId,
      equipmentId: home.equipmentId,
      serial: 'SN-REVIEWED-CORRECTED',
      supersedes: partIdOf(p1),
    });
    expect(await deliver(p2)).toBe('skipped');
    expect(await ledgerOf(partIdOf(p2))).toMatchObject({
      outcome: 'NEEDS_PERSON',
      reason_code: 'CONFIRMED_FACT_DIFFERS',
    });
    const serial = (await current(home.equipmentId)).find(
      (f) => f.attribute === 'identifier.serial',
    );
    expect([serial?.id, serial?.status]).toEqual([reviewed?.id, 'HUMAN_REVIEWED']);
  });

  test('lead ruling, third review pass (MINOR-1): a disputed fact the chain wrote is not corrected without a person', async () => {
    const home = await newHome();
    const requestId = await link(home.propertyId);
    const workOrderId = newId();
    const p1 = part({ requestId, workOrderId, equipmentId: home.equipmentId });
    await deliver(p1);
    const serial = (await current(home.equipmentId)).find(
      (f) => f.attribute === 'identifier.serial',
    );
    if (serial === undefined) throw new Error('no serial');
    // the homeowner disputes the technician's serial
    const [{ version } = { version: 0 }] = await rows<{ version: number }>(
      'SELECT version FROM home.properties WHERE id = $1',
      [home.propertyId],
    );
    await unitOfWork((tx) =>
      app().commands.disputePropertyFact(tx, {
        actor: asHomeowner,
        propertyId: home.propertyId,
        factId: serial.id,
        body: { expected_version: version },
      }),
    );
    const p2 = part({
      requestId,
      workOrderId,
      equipmentId: home.equipmentId,
      serial: 'SN-AFTER-DISPUTE',
      supersedes: partIdOf(p1),
    });
    expect(await deliver(p2)).toBe('skipped');
    expect(await ledgerOf(partIdOf(p2))).toMatchObject({
      outcome: 'NEEDS_PERSON',
      reason_code: 'CONFIRMED_FACT_DIFFERS',
    });
    const after = (await current(home.equipmentId)).find(
      (f) => f.attribute === 'identifier.serial',
    );
    expect([after?.id, after?.status]).toEqual([serial.id, 'DISPUTED']);
  });

  test('third review pass MINOR-2: a part in the middle that wrote nothing does not cut the chain', async () => {
    const home = await newHome();
    const requestId = await link(home.propertyId);
    const workOrderId = newId();
    const p1 = part({ requestId, workOrderId, equipmentId: home.equipmentId });
    await deliver(p1);
    // P2 corrects P1 stating nothing: a person's, and it holds no fact itself
    const p2 = part({
      requestId,
      workOrderId,
      equipmentId: home.equipmentId,
      manufacturer: null,
      model: null,
      serial: null,
      supersedes: partIdOf(p1),
    });
    expect(await deliver(p2)).toBe('skipped');
    expect(await ledgerOf(partIdOf(p2))).toMatchObject({
      outcome: 'NEEDS_PERSON',
      reason_code: 'CORRECTION_IDENTIFIER_CLEARED',
      manufacturer_fact_id: null,
      model_fact_id: null,
      serial_fact_id: null,
    });
    // P3 corrects P2 with a new serial: judged against P1's facts, which the chain wrote, so the
    // correction applies exactly as it would without P2 (make and model unchanged, serial superseded)
    const p3 = part({
      requestId,
      workOrderId,
      equipmentId: home.equipmentId,
      serial: 'SN-AFTER-P2',
      supersedes: partIdOf(p2),
    });
    expect(await deliver(p3)).toBe('applied');
    expect(await ledgerOf(partIdOf(p3))).toMatchObject({ outcome: 'APPLIED', reason_code: null });
    expect(
      (await current(home.equipmentId)).map((f) => [f.attribute, f.value ?? f.identifier]),
    ).toEqual([
      ['manufacturer', 'Example Heating Co'],
      ['identifier.model', 'EXM-40-T'],
      ['identifier.serial', 'SN-AFTER-P2'],
    ]);
    // another P3 that corrects P2 but names another equipment item reaches a person
    const moved = part({
      requestId,
      workOrderId,
      equipmentId: home.otherEquipmentId,
      supersedes: partIdOf(p2),
    });
    expect(await deliver(moved)).toBe('applied');
    expect(await ledgerOf(partIdOf(moved))).toMatchObject({
      outcome: 'NEEDS_PERSON',
      reason_code: 'CORRECTION_EQUIPMENT_CHANGED',
    });
  });

  test('review NIT-2: a predecessor of another work order lends no correction exception', async () => {
    const home = await newHome();
    const requestId = await link(home.propertyId);
    const first = part({ requestId, equipmentId: home.equipmentId });
    await deliver(first);
    const foreign = part({
      requestId,
      equipmentId: home.equipmentId,
      serial: 'SN-OTHER-ORDER-9',
      supersedes: partIdOf(first),
    });
    expect(workOrderOf(foreign)).not.toBe(workOrderOf(first));
    expect(await deliver(foreign)).toBe('skipped');
    expect(await ledgerOf(partIdOf(foreign))).toMatchObject({
      outcome: 'NEEDS_PERSON',
      reason_code: 'CONFIRMED_FACT_DIFFERS',
    });
  });

  test('AC-6: the same event twice, without its marker and concurrently writes one set of facts and one audit row; a different copy throws', async () => {
    const home = await newHome();
    const requestId = await link(home.propertyId);
    const event = part({ requestId, equipmentId: home.equipmentId });
    expect(await deliver(event)).toBe('applied');
    expect(await deliver(event)).toBe('skipped'); // the platform marker
    expect(await markerless(event)).toBe('skipped'); // the ledger row
    expect(await factsOf(home.equipmentId)).toHaveLength(3);
    expect(await auditsOf(partIdOf(event))).toHaveLength(1);
    expect(await confirmedEvents(home.propertyId)).toHaveLength(3);
    const changed = {
      ...event,
      payload: {
        ...event.payload,
        equipment_id: home.otherEquipmentId,
      },
    } as EventEnvelope;
    expect(await rejection(markerless(changed))).toBeInstanceOf(TypeError);
    expect(await current(home.otherEquipmentId)).toEqual([]);

    const raced = await newHome();
    const racedRequest = await link(raced.propertyId);
    const concurrent = part({ requestId: racedRequest, equipmentId: raced.equipmentId });
    const settled = await Promise.allSettled([markerless(concurrent), markerless(concurrent)]);
    expect(settled.filter((s) => s.status === 'fulfilled')).toHaveLength(1);
    // the loser's retry finds the winner's ledger row
    expect(await markerless(concurrent)).toBe('skipped');
    expect(await factsOf(raced.equipmentId)).toHaveLength(3);
    expect(await auditsOf(partIdOf(concurrent))).toHaveLength(1);
  });

  test('D-10: a malformed payload or a non-user actor throws before any write', async () => {
    const home = await newHome();
    const requestId = await link(home.propertyId);
    const good = part({ requestId, equipmentId: home.equipmentId });
    const payload = good.payload;
    const poisons: EventEnvelope[] = [
      { ...good, payload: { ...payload, equipment_id: 'not-a-uuid' } },
      { ...good, payload: { ...payload, serial_number: 42 } },
      { ...good, actor_type: 'system', actor_id: CONSUMER_ID },
      { ...good, event_version: 3 },
    ];
    for (const poison of poisons) {
      const error = await rejection(markerless(poison));
      expect(error).toBeInstanceOf(TypeError);
      expect((error as Error).message).not.toContain('SN-EXAMPLE-0001');
    }
    expect(await ledgerOf(partIdOf(good))).toBeUndefined();
    expect(await factsOf(home.equipmentId)).toEqual([]);
  });

  test('AC-8: no make, model or serial number reaches a log line, an audit row or the ledger', async () => {
    const home = await newHome();
    const requestId = await link(home.propertyId);
    await deliver(
      part({
        requestId,
        equipmentId: home.equipmentId,
        manufacturer: 'NEEDLE-MAKER-77',
        model: 'NEEDLE-MODEL-77',
        serial: 'NEEDLE-SERIAL-77',
      }),
    );
    const differs = part({ requestId, equipmentId: home.equipmentId, serial: 'NEEDLE-SERIAL-78' });
    await deliver(differs);
    const audits = (await readAuditEvents(db(), { actorId: CONSUMER_ID })).map((row) => ({
      text: JSON.stringify([row.after_summary, row.reason]),
    }));
    const ledger = await rows<{ text: string }>(
      'SELECT row_to_json(r)::text AS text FROM home.part_equipment_fact_records r',
    );
    const logs = JSON.stringify(sink.records);
    expect(audits.length).toBeGreaterThan(0);
    for (const text of [...audits.map((a) => a.text), ...ledger.map((l) => l.text), logs]) {
      expect(text).not.toContain('NEEDLE');
    }
  });
});
