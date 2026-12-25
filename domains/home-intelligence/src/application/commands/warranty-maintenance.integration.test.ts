import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

import type { EventEnvelope } from '@fixora/event-types';
import { type AuditEventRow, readAuditEvents } from '@fixora/platform-audit/testing';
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
import { deliverEvent } from '@fixora/platform-idempotency';
import { createOutbox } from '@fixora/platform-outbox';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import { createPrivacyExportStorage } from '@fixora/platform-storage';
import { createMemoryObjectBytesStore } from '@fixora/platform-storage/testing';
import { createDeferred } from '@fixora/test-utils';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  type HomeIntelligenceApplication,
  createHomeIntelligenceApplication,
  createPrivacyExportConsumer,
} from '../../contracts/application.js';
import { connectTestDatabase, newId } from '../../infrastructure/repositories/home.test-support.js';

/**
 * FIX-HOME-009 against a real PostgreSQL (plan section 5): `RecordWarranty` and
 * `RecordMaintenanceCompletion` through the application in one unit of work each, and the two reads.
 * AC-1: a warranty records only the homeowner's fields with `USER_PROVIDED` provenance and no state
 * is computed from its dates; AC-2: no insurance column; AC-3: no schedule table and no due column.
 * Corrections supersede and never overwrite (two concurrent corrections: one wins); subjects of
 * another property, archived and unknown properties are refused with nothing written; the entered
 * text and dates never reach an audit row, an event or a log line; the privacy export section of the
 * person who recorded them holds none (D-17). Fresh ids per test. Needs `DATABASE_URL`.
 */

const root = findRepositoryRoot(process.cwd());
if (root === undefined) throw new Error('the repository root was not found');
const contracts = loadEventContracts({ repositoryRoot: root });

/** Conspicuous entered values, searched for in audit rows, events and log lines. */
const PROVIDER = 'Heronfield Comfort Plan';
const DESCRIPTION = 'Replaced the return-air filter in the hallway closet';
const START = '2021-03-14';
const END = '2031-03-13';

/** The exact keys of a warranty read: nothing computed, no actor (D-4, D-13). */
const WARRANTY_KEYS = [
  'end_date',
  'property_id',
  'provider_name',
  'recorded_at',
  'source_type',
  'start_date',
  'status',
  'subject',
  'superseded_by_warranty_id',
  'supersedes_warranty_id',
  'warranty_id',
];
const MAINTENANCE_KEYS = [
  'description',
  'maintenance_record_id',
  'performed_on',
  'property_id',
  'recorded_at',
  'source_type',
  'status',
  'subject',
  'superseded_by_maintenance_record_id',
  'supersedes_maintenance_record_id',
];

describe('FIX-HOME-009: warranty entries and maintenance records', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const sink = createMemorySink();
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };
  const logger = createLogger({
    identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
    sink,
  });
  let app: HomeIntelligenceApplication;

  const unitOfWork = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
      db().transaction(work),
    );
  const codeOf = async (promise: Promise<unknown>): Promise<string> => {
    try {
      await promise;
    } catch (error) {
      return isAppError(error) ? error.code : (error as Error).message;
    }
    return 'resolved';
  };
  /** Every message on the refusal's cause chain (the trigger's own text is the pg error's). */
  const refusalMessages = async (promise: Promise<unknown>): Promise<string> => {
    try {
      await promise;
    } catch (error) {
      const messages: string[] = [];
      let current: unknown = error;
      for (let depth = 0; depth < 5 && current instanceof Error; depth += 1) {
        messages.push(current.message);
        current = current.cause;
      }
      return messages.join(' | ');
    }
    return 'resolved';
  };
  const fieldsOf = async (promise: Promise<unknown>): Promise<unknown> => {
    try {
      await promise;
    } catch (error) {
      if (isAppError(error)) return (error.details as { fields?: unknown } | undefined)?.fields;
      throw error;
    }
    throw new Error('expected a refusal');
  };
  const count = async (sql: string, params: readonly string[]): Promise<number> => {
    const result = await db().transaction((tx) => tx.query<{ n: string }>(sql, [...params]));
    return Number(result.rows[0]?.n ?? '0');
  };
  /** Records, audit rows and outbox rows of one property: what a refusal must leave unchanged. */
  const written = async (propertyId: string): Promise<[number, number, number, number]> => [
    await count('SELECT count(*)::text AS n FROM home.warranties WHERE property_id = $1', [
      propertyId,
    ]),
    await count('SELECT count(*)::text AS n FROM home.maintenance_records WHERE property_id = $1', [
      propertyId,
    ]),
    (await recordAudits(propertyId)).length,
    await recordEvents(propertyId),
  ];
  /** The property's record audit rows, through the platform audit test reader (never raw SQL). */
  const actorOf = new Map<string, string>();
  async function recordAudits(propertyId: string): Promise<readonly AuditEventRow[]> {
    const actorId = actorOf.get(propertyId);
    if (actorId === undefined) return [];
    return (await readAuditEvents(db(), { actorId })).filter(
      (row) => row.resource_id === propertyId && /^home\.[a-z_]+\.record$/.test(row.action),
    );
  }
  /** The record events of the property's records, through the platform outbox test reader. */
  async function recordEvents(propertyId: string): Promise<number> {
    const ids = await db().transaction((tx) =>
      tx.query<{ id: string }>(
        'SELECT id FROM home.warranties WHERE property_id = $1 UNION ALL SELECT id FROM home.maintenance_records WHERE property_id = $1',
        [propertyId],
      ),
    );
    let total = 0;
    for (const row of ids.rows)
      total += (await readOutboxEvents(db(), { aggregateId: row.id })).length;
    return total;
  }

  interface Home {
    readonly propertyId: string;
    readonly systemId: string;
    readonly equipmentId: string;
    readonly actor: { readonly type: 'user'; readonly userId: string };
  }

  const home = async (): Promise<Home> => {
    const actor = { type: 'user', userId: newId() } as const;
    const created = await unitOfWork((tx) =>
      app.commands.createProperty(tx, { actor, body: { household_id: newId() } }),
    );
    const propertyId = created.aggregateId;
    actorOf.set(propertyId, actor.userId);
    const system = await unitOfWork((tx) =>
      app.commands.addPropertySystem(tx, {
        actor,
        propertyId,
        body: { expected_version: 1, category_key: 'heating_cooling' },
      }),
    );
    const systemId = system.data.system.system_id;
    const item = await unitOfWork((tx) =>
      app.commands.addEquipment(tx, {
        actor,
        propertyId,
        body: { expected_version: 2, system_id: systemId, category_key: 'furnace' },
      }),
    );
    return { propertyId, systemId, equipmentId: item.data.equipment.equipment_id, actor };
  };

  const warranty = (h: Home, body: Record<string, unknown>, supersedesWarrantyId?: string) =>
    unitOfWork((tx) =>
      app.commands.recordWarranty(tx, {
        actor: h.actor,
        propertyId: h.propertyId,
        body,
        ...(supersedesWarrantyId === undefined ? {} : { supersedesWarrantyId }),
      }),
    );
  const maintenance = (
    h: Home,
    body: Record<string, unknown>,
    supersedesMaintenanceRecordId?: string,
  ) =>
    unitOfWork((tx) =>
      app.commands.recordMaintenanceCompletion(tx, {
        actor: h.actor,
        propertyId: h.propertyId,
        body,
        ...(supersedesMaintenanceRecordId === undefined ? {} : { supersedesMaintenanceRecordId }),
      }),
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
    app = createHomeIntelligenceApplication({
      database,
      outbox: createOutbox({ contracts }),
      logger,
      telemetry: NOOP_TELEMETRY,
    });
  });

  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  test('AC-1: a warranty records only the homeowner fields with USER_PROVIDED provenance, as entered', async () => {
    const h = await home();
    const recorded = await warranty(h, {
      subject: { type: 'equipment', id: h.equipmentId },
      provider_name: PROVIDER,
      start_date: START,
      end_date: END,
    });
    expect(recorded.outcome).toBe('created');
    expect(recorded.eventType).toBe('fixora.home_intelligence.warranty_recorded');
    expect(Object.keys(recorded.data).sort()).toEqual(WARRANTY_KEYS);
    expect(recorded.data).toMatchObject({
      warranty_id: recorded.aggregateId,
      property_id: h.propertyId,
      subject: { type: 'equipment', id: h.equipmentId },
      provider_name: PROVIDER,
      start_date: START,
      end_date: END,
      source_type: 'USER_PROVIDED',
      status: 'REPORTED',
      supersedes_warranty_id: null,
      superseded_by_warranty_id: null,
    });
    const stored = await db().transaction((tx) =>
      tx.query(
        "SELECT subject_type, system_id, equipment_id, provider_name, to_char(start_date, 'YYYY-MM-DD') AS start_date, to_char(end_date, 'YYYY-MM-DD') AS end_date, supersedes_warranty_id, source_type, actor_type, actor_id FROM home.warranties WHERE id = $1",
        [recorded.aggregateId],
      ),
    );
    expect(stored.rows).toEqual([
      {
        subject_type: 'equipment',
        system_id: null,
        equipment_id: h.equipmentId,
        provider_name: PROVIDER,
        start_date: START,
        end_date: END,
        supersedes_warranty_id: null,
        source_type: 'USER_PROVIDED',
        actor_type: 'user',
        actor_id: h.actor.userId,
      },
    ]);
    const list = await app.queries.listWarranties(h.propertyId);
    expect(list.warranties).toEqual([recorded.data]);
    expect(list.next_after).toBeNull();
  });

  test('AC-1: no state is computed from the dates: a long-ended and a future warranty read the same way', async () => {
    const h = await home();
    const ended = await warranty(h, {
      subject: { type: 'property', id: null },
      provider_name: PROVIDER,
      start_date: '1999-01-01',
      end_date: '2000-01-01',
    });
    const future = await warranty(h, {
      subject: { type: 'property', id: null },
      provider_name: PROVIDER,
      start_date: '2090-01-01',
      end_date: '2099-12-31',
    });
    const undated = await warranty(h, {
      subject: { type: 'property', id: null },
      provider_name: PROVIDER,
    });
    const list = await app.queries.listWarranties(h.propertyId);
    for (const id of [ended.aggregateId, future.aggregateId, undated.aggregateId]) {
      const entry = list.warranties.find((item) => item.warranty_id === id);
      expect(Object.keys(entry ?? {}).sort()).toEqual(WARRANTY_KEYS);
      expect(entry?.status).toBe('REPORTED');
    }
    expect(list.warranties.find((item) => item.warranty_id === undated.aggregateId)).toMatchObject({
      start_date: null,
      end_date: null,
    });
  });

  test('AC-1: a body naming a source, a status, an actor, a coverage or an insurance field is refused and writes nothing', async () => {
    const h = await home();
    const before = await written(h.propertyId);
    const base = { subject: { type: 'property', id: null }, provider_name: PROVIDER };
    for (const extra of [
      { source_type: 'TECHNICIAN_CONFIRMED' },
      { status: 'ACTIVE' },
      { actor_id: newId() },
      { coverage: 'covered' },
      { insurance_provider: 'x' },
      { expires_at: END },
    ]) {
      expect(await fieldsOf(warranty(h, { ...base, ...extra }))).toEqual(['body']);
    }
    expect(
      await fieldsOf(
        maintenance(h, {
          subject: { type: 'property', id: null },
          performed_on: START,
          description: DESCRIPTION,
          next_due_on: END,
        }),
      ),
    ).toEqual(['body']);
    expect(await written(h.propertyId)).toEqual(before);
  });

  test('the values are validated before any statement: calendar dates, an end before the start, the text bounds', async () => {
    const h = await home();
    const before = await written(h.propertyId);
    const subject = { type: 'property', id: null };
    expect(
      await fieldsOf(warranty(h, { subject, provider_name: PROVIDER, start_date: '2026-02-30' })),
    ).toEqual(['start_date']);
    expect(
      await fieldsOf(
        warranty(h, { subject, provider_name: PROVIDER, start_date: END, end_date: START }),
      ),
    ).toEqual(['end_date', 'start_date']);
    expect(await fieldsOf(warranty(h, { subject, provider_name: '   ' }))).toEqual([
      'provider_name',
    ]);
    expect(await fieldsOf(warranty(h, { subject, provider_name: 'x'.repeat(201) }))).toEqual([
      'provider_name',
    ]);
    expect(
      await fieldsOf(warranty(h, { subject: { type: 'system' }, provider_name: PROVIDER })),
    ).toEqual(['subject']);
    expect(
      await fieldsOf(maintenance(h, { subject, performed_on: '2026-13-01', description: 'x' })),
    ).toEqual(['performed_on']);
    // review m-3: a line feed is allowed in a description; every other control character is not
    for (const control of ['a\rb', 'a\tb', 'a\u0007b', 'a\u0085b']) {
      expect(
        await fieldsOf(maintenance(h, { subject, performed_on: START, description: control })),
        JSON.stringify(control),
      ).toEqual(['description']);
    }
    expect(await fieldsOf(warranty(h, { subject, provider_name: 'line\nfeed' }))).toEqual([
      'provider_name',
    ]);
    const multiline = await maintenance(h, {
      subject,
      performed_on: START,
      description: 'Changed the filter\nChecked the drain line',
    });
    expect(multiline.data.description).toBe('Changed the filter\nChecked the drain line');
    expect(
      await fieldsOf(
        maintenance(h, { subject, performed_on: START, description: 'x'.repeat(4001) }),
      ),
    ).toEqual(['description']);
    // the bounds themselves are accepted
    await warranty(h, {
      subject,
      provider_name: 'x'.repeat(200),
      start_date: START,
      end_date: START,
    });
    await maintenance(h, { subject, performed_on: '2024-02-29', description: 'x'.repeat(4000) });
    const after = await written(h.propertyId);
    expect([after[0] - before[0], after[1] - before[1]]).toEqual([1, 2]);
  });

  test('a subject of another property is HOME_SUBJECT_NOT_FOUND and writes nothing', async () => {
    const h = await home();
    const other = await home();
    const before = await written(h.propertyId);
    expect(
      await codeOf(
        warranty(h, {
          subject: { type: 'equipment', id: other.equipmentId },
          provider_name: PROVIDER,
        }),
      ),
    ).toBe('HOME_SUBJECT_NOT_FOUND');
    expect(
      await codeOf(
        maintenance(h, {
          subject: { type: 'system', id: other.systemId },
          performed_on: START,
          description: DESCRIPTION,
        }),
      ),
    ).toBe('HOME_SUBJECT_NOT_FOUND');
    expect(await written(h.propertyId)).toEqual(before);
  });

  test('a correction supersedes and never overwrites; a second correction of the same record is refused', async () => {
    const h = await home();
    const first = await warranty(h, {
      subject: { type: 'system', id: h.systemId },
      provider_name: PROVIDER,
      start_date: START,
    });
    const corrected = await warranty(
      h,
      { subject: { type: 'system', id: h.systemId }, provider_name: 'Heronfield', end_date: END },
      first.aggregateId,
    );
    expect(corrected.data.supersedes_warranty_id).toBe(first.aggregateId);
    expect(corrected.data.status).toBe('REPORTED');
    const list = await app.queries.listWarranties(h.propertyId);
    expect(list.warranties.map((item) => [item.warranty_id, item.status])).toEqual([
      [corrected.aggregateId, 'REPORTED'],
      [first.aggregateId, 'SUPERSEDED'],
    ]);
    // the predecessor is kept exactly as entered, linked to its successor
    expect(list.warranties[1]).toEqual({
      ...first.data,
      status: 'SUPERSEDED',
      superseded_by_warranty_id: corrected.aggregateId,
    });
    const before = await written(h.propertyId);
    expect(
      await codeOf(
        warranty(
          h,
          { subject: { type: 'property', id: null }, provider_name: 'x' },
          first.aggregateId,
        ),
      ),
    ).toBe('HOME_RECORD_SUPERSEDED');
    expect(await written(h.propertyId)).toEqual(before);
  });

  test('a correction naming an unknown record or one of another property is HOME_RECORD_NOT_FOUND', async () => {
    const h = await home();
    const other = await home();
    const theirs = await maintenance(other, {
      subject: { type: 'property', id: null },
      performed_on: START,
      description: DESCRIPTION,
    });
    const before = await written(h.propertyId);
    const body = { subject: { type: 'property', id: null }, performed_on: START, description: 'x' };
    expect(await codeOf(maintenance(h, body, theirs.aggregateId))).toBe('HOME_RECORD_NOT_FOUND');
    expect(await codeOf(maintenance(h, body, newId()))).toBe('HOME_RECORD_NOT_FOUND');
    // a warranty id is not a maintenance record
    const w = await warranty(h, {
      subject: { type: 'property', id: null },
      provider_name: PROVIDER,
    });
    expect(await codeOf(maintenance(h, body, w.aggregateId))).toBe('HOME_RECORD_NOT_FOUND');
    const after = await written(h.propertyId);
    expect([after[0] - before[0], after[1] - before[1]]).toEqual([1, 0]);
  });

  test('two concurrent corrections of one record: one is recorded, the other refused with nothing written (D-5)', async () => {
    const h = await home();
    const first = await maintenance(h, {
      subject: { type: 'property', id: null },
      performed_on: START,
      description: DESCRIPTION,
    });
    const body = {
      subject: { type: 'property', id: null },
      performed_on: END,
      description: 'second',
    };
    const hold = createDeferred<undefined>();
    const inserted = createDeferred<undefined>();
    // the first correction inserts its row, then holds its transaction open
    const winner = unitOfWork(async (tx) => {
      const result = await app.commands.recordMaintenanceCompletion(tx, {
        actor: h.actor,
        propertyId: h.propertyId,
        supersedesMaintenanceRecordId: first.aggregateId,
        body,
      });
      inserted.resolve(undefined);
      await hold.promise;
      return result;
    });
    await inserted.promise;
    // the second passes the predecessor check (the first is uncommitted) and waits on the unique key
    const loser = codeOf(maintenance(h, body, first.aggregateId));
    let waiting = 0;
    for (let attempt = 0; attempt < 250; attempt += 1) {
      waiting = await count(
        "SELECT count(*)::text AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE 'INSERT INTO home.maintenance_records%'",
        [],
      );
      if (waiting > 0) break;
      await delay(20);
    }
    // review m-2: the race is exercised only when the second correction is seen waiting on the lock
    expect(waiting).toBeGreaterThan(0);
    hold.resolve(undefined);
    expect((await winner).outcome).toBe('created');
    expect(await loser).toBe('HOME_RECORD_SUPERSEDED');
    const [, records, audits, events] = await written(h.propertyId);
    expect([records, audits, events]).toEqual([2, 2, 2]);
  });

  test('an archived property refuses writes and still reads; an unknown property is HOME_PROPERTY_NOT_FOUND', async () => {
    const h = await home();
    const kept = await warranty(h, {
      subject: { type: 'property', id: null },
      provider_name: PROVIDER,
    });
    await unitOfWork((tx) =>
      app.commands.archiveProperty(tx, {
        actor: h.actor,
        propertyId: h.propertyId,
        body: { expected_version: 3 },
      }),
    );
    const before = await written(h.propertyId);
    expect(
      await codeOf(
        warranty(h, { subject: { type: 'property', id: null }, provider_name: PROVIDER }),
      ),
    ).toBe('HOME_PROPERTY_ARCHIVED');
    expect(
      await codeOf(
        maintenance(h, {
          subject: { type: 'property', id: null },
          performed_on: START,
          description: 'x',
        }),
      ),
    ).toBe('HOME_PROPERTY_ARCHIVED');
    expect(await written(h.propertyId)).toEqual(before);
    expect((await app.queries.listWarranties(h.propertyId)).warranties).toEqual([kept.data]);
    const unknown = { ...h, propertyId: newId() };
    expect(
      await codeOf(
        warranty(unknown, { subject: { type: 'property', id: null }, provider_name: 'x' }),
      ),
    ).toBe('HOME_PROPERTY_NOT_FOUND');
    expect(await codeOf(app.queries.listWarranties(unknown.propertyId))).toBe(
      'HOME_PROPERTY_NOT_FOUND',
    );
    expect(await codeOf(app.queries.listMaintenanceRecords(unknown.propertyId))).toBe(
      'HOME_PROPERTY_NOT_FOUND',
    );
  });

  test('maintenance: recorded as entered, corrected by a successor; the reads page newest first', async () => {
    const h = await home();
    const recorded = await maintenance(h, {
      subject: { type: 'equipment', id: h.equipmentId },
      performed_on: START,
      description: DESCRIPTION,
    });
    expect(recorded.eventType).toBe('fixora.home_intelligence.maintenance_completed');
    expect(Object.keys(recorded.data).sort()).toEqual(MAINTENANCE_KEYS);
    expect(recorded.data).toMatchObject({
      subject: { type: 'equipment', id: h.equipmentId },
      performed_on: START,
      description: DESCRIPTION,
      source_type: 'USER_PROVIDED',
      status: 'REPORTED',
    });
    for (let index = 0; index < 50; index += 1) {
      await maintenance(h, {
        subject: { type: 'property', id: null },
        performed_on: START,
        description: `entry ${String(index)}`,
      });
    }
    const first = await app.queries.listMaintenanceRecords(h.propertyId);
    expect(first.maintenance_records).toHaveLength(50);
    expect(first.next_after).toBe(first.maintenance_records[49]?.maintenance_record_id);
    expect(first.maintenance_records[0]?.description).toBe('entry 49');
    const second = await app.queries.listMaintenanceRecords(h.propertyId, first.next_after ?? '');
    expect(second.maintenance_records.map((item) => item.maintenance_record_id)).toEqual([
      recorded.aggregateId,
    ]);
    expect(second.next_after).toBeNull();
    expect(await fieldsOf(app.queries.listMaintenanceRecords(h.propertyId, newId()))).toEqual([
      'after',
    ]);
    expect(await fieldsOf(app.queries.listWarranties(h.propertyId, 'not-a-uuid'))).toEqual([
      'after',
    ]);
  });

  test('audit and events carry ids and codes only: no entered text or date reaches an audit row, an event or a log line', async () => {
    const h = await home();
    sink.clear();
    const w = await warranty(h, {
      subject: { type: 'equipment', id: h.equipmentId },
      provider_name: PROVIDER,
      start_date: START,
      end_date: END,
    });
    const m = await maintenance(h, {
      subject: { type: 'system', id: h.systemId },
      performed_on: START,
      description: DESCRIPTION,
    });
    const corrected = await maintenance(
      h,
      { subject: { type: 'system', id: h.systemId }, performed_on: END, description: DESCRIPTION },
      m.aggregateId,
    );
    const audits = {
      rows: (await recordAudits(h.propertyId)).map((row) => ({
        action: row.action,
        before_summary: row.before_summary,
        after_summary: row.after_summary,
      })),
    };
    expect(audits.rows).toEqual([
      {
        action: 'home.warranty.record',
        before_summary: null,
        after_summary: {
          warranty_id: w.aggregateId,
          subject_type: 'equipment',
          subject_id: h.equipmentId,
          source_type: 'USER_PROVIDED',
          status: 'REPORTED',
          supersedes_warranty_id: null,
        },
      },
      {
        action: 'home.maintenance_record.record',
        before_summary: null,
        after_summary: {
          maintenance_record_id: m.aggregateId,
          subject_type: 'system',
          subject_id: h.systemId,
          source_type: 'USER_PROVIDED',
          status: 'REPORTED',
          supersedes_maintenance_record_id: null,
        },
      },
      {
        action: 'home.maintenance_record.record',
        before_summary: { maintenance_record_id: m.aggregateId, status: 'REPORTED' },
        after_summary: {
          maintenance_record_id: corrected.aggregateId,
          subject_type: 'system',
          subject_id: h.systemId,
          source_type: 'USER_PROVIDED',
          status: 'REPORTED',
          supersedes_maintenance_record_id: m.aggregateId,
        },
      },
    ]);
    const [warrantyEvent] = await readOutboxEvents(db(), { aggregateId: w.aggregateId });
    expect(warrantyEvent).toMatchObject({
      event_type: 'fixora.home_intelligence.warranty_recorded',
      aggregate_type: 'Warranty',
      actor_type: 'user',
      actor_id: h.actor.userId,
      payload_json: {
        warranty_id: w.aggregateId,
        property_id: h.propertyId,
        subject: { type: 'equipment', id: h.equipmentId },
        source_type: 'USER_PROVIDED',
        status: 'REPORTED',
        supersedes_warranty_id: null,
      },
    });
    const [correctionEvent] = await readOutboxEvents(db(), { aggregateId: corrected.aggregateId });
    expect(correctionEvent?.aggregate_type).toBe('MaintenanceRecord');
    expect(correctionEvent?.payload_json).toEqual({
      maintenance_record_id: corrected.aggregateId,
      property_id: h.propertyId,
      subject: { type: 'system', id: h.systemId },
      source_type: 'USER_PROVIDED',
      status: 'REPORTED',
      supersedes_maintenance_record_id: m.aggregateId,
    });
    const everything = JSON.stringify([
      audits.rows,
      await readOutboxEvents(db(), { aggregateId: w.aggregateId }),
      await readOutboxEvents(db(), { aggregateId: m.aggregateId }),
      await readOutboxEvents(db(), { aggregateId: corrected.aggregateId }),
      sink.records,
    ]);
    for (const entered of [PROVIDER, DESCRIPTION, START, END]) {
      expect(everything).not.toContain(entered);
    }
    expect(sink.records.some((record) => record.operation === 'RecordWarranty')).toBe(true);
  });

  test('D-17: the privacy export section of the person who recorded the entries holds none of them', async () => {
    const h = await home();
    await warranty(h, { subject: { type: 'property', id: null }, provider_name: PROVIDER });
    await maintenance(h, {
      subject: { type: 'property', id: null },
      performed_on: START,
      description: DESCRIPTION,
    });
    const storage = createPrivacyExportStorage(createMemoryObjectBytesStore());
    const consumer = createPrivacyExportConsumer({
      storage,
      storageTimeoutMs: 5_000,
      exportState: () => Promise.resolve('open'),
    });
    const exportId = newId();
    await deliverEvent(unitOfWork, consumer, {
      event_id: newId(),
      payload: { export_id: exportId, user_id: h.actor.userId },
    } as unknown as EventEnvelope);
    const bytes = await storage.read(exportId, 'home-intelligence.json', {
      correlationId: randomUUID(),
      cancellation: new AbortController().signal,
    });
    const section = JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
    expect(Object.keys(section).sort()).toEqual(['section', 'user_id', 'waitlist_entries']);
    expect(JSON.stringify(section)).not.toContain(PROVIDER);
    expect(JSON.stringify(section)).not.toContain(DESCRIPTION);
  });

  test('the records are append only: UPDATE, DELETE and TRUNCATE are refused (invariant 3; G-HOME-009-3 placeholder)', async () => {
    const h = await home();
    const w = await warranty(h, {
      subject: { type: 'property', id: null },
      provider_name: PROVIDER,
    });
    const m = await maintenance(h, {
      subject: { type: 'property', id: null },
      performed_on: START,
      description: DESCRIPTION,
    });
    for (const [sql, id] of [
      ["UPDATE home.warranties SET provider_name = 'changed' WHERE id = $1", w.aggregateId],
      ['DELETE FROM home.warranties WHERE id = $1', w.aggregateId],
      ["UPDATE home.maintenance_records SET description = 'changed' WHERE id = $1", m.aggregateId],
      ['DELETE FROM home.maintenance_records WHERE id = $1', m.aggregateId],
    ] as const) {
      // review n-2: refused by the append-only trigger itself, by its own message
      expect(await refusalMessages(db().transaction((tx) => tx.query(sql, [id]))), sql).toMatch(
        /home\.(warranties|maintenance_records) keeps recorded history: (UPDATE|DELETE) is not permitted/,
      );
    }
    for (const table of ['home.warranties', 'home.maintenance_records']) {
      expect(
        await refusalMessages(db().transaction((tx) => tx.query(`TRUNCATE ${table}`))),
        table,
      ).toContain(`${table} keeps recorded history: TRUNCATE is not permitted`);
    }
    expect((await written(h.propertyId)).slice(0, 2)).toEqual([1, 1]);
  });

  test('AC-2 and AC-3: no insurance column, no schedule table, no coverage, expiry or due column', async () => {
    const columns = await db().transaction((tx) =>
      tx.query<{ table_name: string; column_name: string }>(
        "SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'home' ORDER BY table_name, ordinal_position",
      ),
    );
    expect(columns.rows.filter((row) => /insur/i.test(row.column_name))).toEqual([]);
    expect(
      columns.rows
        .filter((row) => ['warranties', 'maintenance_records'].includes(row.table_name))
        .filter((row) =>
          /cover|expir|due|interval|next|claim|status|schedule/i.test(row.column_name),
        ),
    ).toEqual([]);
    const tables = await db().transaction((tx) =>
      tx.query<{ table_name: string }>(
        "SELECT table_name FROM information_schema.tables WHERE table_schema = 'home' AND (table_name ~ 'schedule' OR table_name ~ 'insur')",
      ),
    );
    expect(tables.rows).toEqual([]);
    expect(
      columns.rows.filter((row) => row.table_name === 'warranties').map((row) => row.column_name),
    ).toEqual([
      'id',
      'property_id',
      'subject_type',
      'system_id',
      'equipment_id',
      'provider_name',
      'start_date',
      'end_date',
      'supersedes_warranty_id',
      'source_type',
      'actor_type',
      'actor_id',
      'recorded_at',
    ]);
  });
});
