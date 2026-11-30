import type { EventEnvelope } from '@fixora/event-types';
import type { Database, QueryRow } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { SYSTEM_ACTORS, systemActorId } from '@fixora/platform-events';
import { type EventConsumer, consumeOnce } from '@fixora/platform-idempotency';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { HOME_PROPERTY_NOT_FOUND } from '../../domain/errors/home-errors.js';
import {
  SERVICE_HISTORY_PAGE_LIMIT,
  type ServiceHistoryResponse,
  listServiceHistory,
} from '../../application/queries/service-history-queries.js';
import {
  appRejection,
  connectTestDatabase,
  constraintOf,
  newId,
  rejection,
} from '../repositories/home.test-support.js';
import {
  PART_INSTALLED_CONSUMER,
  SERVICE_HISTORY_CONSUMERS,
  SERVICE_OUTCOME_RECORDED_CONSUMER,
  SERVICE_REQUESTED_CONSUMER,
  TECHNICIAN_FINDING_RECORDED_CONSUMER,
  WORK_COMPLETED_CONSUMER,
  createServiceHistoryConsumers,
} from './service-history-consumers.js';

/**
 * FIX-HOME-008 on a real PostgreSQL (FIX-HOME-008's migration; plan decisions D-1 to D-7, D-10, D-11): the
 * five completed-work learning consumers through `consumeOnce`, and `ListServiceHistory` over what
 * they recorded. Duplicate, concurrent and marker-less deliveries record once; every delivery order
 * of one job's events gives the same read; a different copy of a stored record is refused and writes
 * nothing; each row carries its source, actor, instant, consumed event and recording consumer; a
 * superseded record stays, linked to its successor; the tables refuse UPDATE, DELETE and TRUNCATE;
 * an archived property's work is recorded but not read; an unknown property is refused; only the
 * request's creator reads an entry (OD-W7-09 placeholder C, in the query); each table's columns are
 * pinned exactly.
 */

const TABLES = [
  'service_request_links',
  'service_history_entries',
  'service_history_findings',
  'installed_part_projections',
  'service_history_outcomes',
] as const;

let database: Database | undefined;
let admin: DatabaseTestAdmin | undefined;
const db = (): Database => {
  if (database === undefined) throw new Error('database not initialised');
  return database;
};
const rows = <Row extends QueryRow>(text: string, params: readonly (string | Date | null)[] = []) =>
  db().transaction(async (tx) => (await tx.query<Row>(text, params)).rows);

const consumers = createServiceHistoryConsumers();
const consumer = (name: string): EventConsumer => {
  const found = consumers.find((c) => c.name === name);
  if (found === undefined) throw new Error(`no consumer ${name}`);
  return found;
};
const deliver = (name: string, event: EventEnvelope) =>
  db().transaction((tx) =>
    consumeOnce(tx, { consumer: name, event }, (handlerTx) =>
      consumer(name).handle(handlerTx, event),
    ),
  );
/** The handler alone, as a delivery whose platform marker is long gone reaches it. */
const markerless = (name: string, event: EventEnvelope) =>
  db().transaction((tx) => consumer(name).handle(tx, event));

const TECHNICIAN = newId(); // the technician's internal user id (the envelope actor)
const STAFF = newId();
const REQUESTER = newId(); // the homeowner who created the requests (SERVICE_REQUESTED.requester_user_id)

function envelope(
  eventType: string,
  payload: Record<string, unknown>,
  actorId: string = TECHNICIAN,
): EventEnvelope {
  return {
    event_id: newId(),
    event_type: eventType,
    event_version: 1,
    aggregate_type: 'WorkOrder',
    aggregate_id: newId(),
    occurred_at: '2026-11-27T10:00:00.000Z',
    recorded_at: '2026-11-27T10:00:00.000Z',
    actor_type: 'user',
    actor_id: actorId,
    market_id: null,
    correlation_id: newId(),
    causation_id: null,
    payload,
    metadata: { schema_version: 1 },
  } as unknown as EventEnvelope;
}

async function newProperty(status: 'DRAFT' | 'ARCHIVED' = 'DRAFT'): Promise<string> {
  const id = newId();
  await rows(
    'INSERT INTO home.properties (id, household_id, status, version) VALUES ($1, $2, $3, 1)',
    [id, newId(), 'DRAFT'],
  );
  if (status === 'ARCHIVED') {
    await rows("UPDATE home.properties SET status = 'ARCHIVED', version = 2 WHERE id = $1", [id]);
  }
  return id;
}

interface Job {
  readonly propertyId: string;
  readonly requesterId: string;
  readonly workOrderId: string;
  readonly events: Readonly<Record<string, readonly (readonly [string, EventEnvelope])[]>>;
  /** Every event of the job, each with its consumer. */
  readonly all: readonly (readonly [string, EventEnvelope])[];
}

/** One completed job: its request, two findings (one corrects the other), two parts (one replaced), two outcomes. */
function job(
  propertyId: string,
  completedAt = '2026-11-27T12:00:00.000Z',
  requesterId: string = REQUESTER,
): Job {
  const requestId = newId();
  const workOrderId = newId();
  const [finding1, finding2, part1, part2, outcome1, outcome2] = [
    newId(),
    newId(),
    newId(),
    newId(),
    newId(),
    newId(),
  ];
  const request = envelope('fixora.marketplace_fulfillment.service_requested', {
    service_request_id: requestId,
    requester_user_id: requesterId,
    property_id: propertyId,
    diagnostic_case_id: newId(),
    trade_code: 'HVAC',
    service_region_id: null,
    state: 'CREATED',
    requested_at: '2026-11-26T09:00:00.000Z',
  });
  const finding = (id: string, supersedes: string | null, at: string) =>
    envelope('fixora.service_execution.technician_finding_recorded', {
      finding_id: id,
      work_order_id: workOrderId,
      technician_id: newId(),
      source_type: 'TECHNICIAN_CONFIRMED',
      observed_at: at,
      supersedes_finding_id: supersedes,
    });
  const part = (id: string, supersedes: string | null, at: string) =>
    envelope('fixora.service_execution.part_installed', {
      installed_part_id: id,
      work_order_id: workOrderId,
      work_task_id: null,
      quantity: 2,
      technician_id: newId(),
      installed_at: at,
      supersedes_installed_part_id: supersedes,
    });
  const outcome = (id: string, supersedes: string | null, code: string, at: string) =>
    envelope(
      'fixora.service_execution.service_outcome_recorded',
      {
        service_outcome_id: id,
        work_order_id: workOrderId,
        outcome_code: code,
        supersedes_outcome_id: supersedes,
        recorded_at: at,
      },
      STAFF,
    );
  const completed = envelope('fixora.service_execution.work_completed', {
    work_order_id: workOrderId,
    service_request_id: requestId,
    assignment_id: newId(),
    technician_id: newId(),
    technician_completion_id: newId(),
    policy_decision_id: null,
    evidence_ids: [newId()],
    completed_at: completedAt,
  });
  const events = {
    [SERVICE_REQUESTED_CONSUMER]: [[SERVICE_REQUESTED_CONSUMER, request]] as const,
    [TECHNICIAN_FINDING_RECORDED_CONSUMER]: [
      [TECHNICIAN_FINDING_RECORDED_CONSUMER, finding(finding1, null, '2026-11-27T10:00:00.000Z')],
      [
        TECHNICIAN_FINDING_RECORDED_CONSUMER,
        finding(finding2, finding1, '2026-11-27T10:05:00.000Z'),
      ],
    ] as const,
    [PART_INSTALLED_CONSUMER]: [
      [PART_INSTALLED_CONSUMER, part(part1, null, '2026-11-27T11:00:00.000Z')],
      [PART_INSTALLED_CONSUMER, part(part2, part1, '2026-11-27T11:10:00.000Z')],
    ] as const,
    [WORK_COMPLETED_CONSUMER]: [[WORK_COMPLETED_CONSUMER, completed]] as const,
    [SERVICE_OUTCOME_RECORDED_CONSUMER]: [
      [
        SERVICE_OUTCOME_RECORDED_CONSUMER,
        outcome(outcome1, null, 'RESOLVED', '2026-11-27T13:00:00.000Z'),
      ],
      [
        SERVICE_OUTCOME_RECORDED_CONSUMER,
        outcome(outcome2, outcome1, 'PARTIALLY_RESOLVED', '2026-11-27T13:30:00.000Z'),
      ],
    ] as const,
  };
  return { propertyId, requesterId, workOrderId, events, all: Object.values(events).flat() };
}

/** The `index`th event a job delivers to `name`. */
function eventOf(j: Job, name: string, index = 0): EventEnvelope {
  const found = j.events[name]?.[index]?.[1];
  if (found === undefined) throw new Error(`no event ${String(index)} for ${name}`);
  return found;
}

/** A read with every id replaced by its first-seen label, so two jobs' reads can be compared. */
function normalised(read: ServiceHistoryResponse): unknown {
  const labels = new Map<string, string>();
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  return JSON.parse(JSON.stringify(read), (_key, value: unknown) => {
    if (typeof value !== 'string' || !UUID.test(value)) return value;
    const label = labels.get(value) ?? `id-${String(labels.size)}`;
    labels.set(value, label);
    return label;
  });
}

const count = async (table: string, workOrderOrRequest: string, column = 'work_order_id') =>
  Number(
    (
      await rows<{ n: string }>(
        `SELECT count(*)::text AS n FROM home.${table} WHERE ${column} = $1`,
        [workOrderOrRequest],
      )
    )[0]?.n,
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

describe("FIX-HOME-008 completed-work learning consumers (FIX-HOME-008's migration)", () => {
  test('the five consumers, by name and event type, version 1 (PART_INSTALLED also version 2, FIX-SVC-008 D-5)', () => {
    expect(consumers.map((c) => [c.name, c.eventType, c.versions])).toEqual([
      [SERVICE_REQUESTED_CONSUMER, 'fixora.marketplace_fulfillment.service_requested', [1]],
      [WORK_COMPLETED_CONSUMER, 'fixora.service_execution.work_completed', [1]],
      [
        TECHNICIAN_FINDING_RECORDED_CONSUMER,
        'fixora.service_execution.technician_finding_recorded',
        [1],
      ],
      [PART_INSTALLED_CONSUMER, 'fixora.service_execution.part_installed', [1, 2]],
      [SERVICE_OUTCOME_RECORDED_CONSUMER, 'fixora.service_execution.service_outcome_recorded', [1]],
    ]);
    expect(SERVICE_HISTORY_CONSUMERS).toEqual(consumers.map((c) => c.name));
  });

  test('AC-1: each event delivered twice, concurrently and without its marker records one row', async () => {
    const one = job(await newProperty());
    for (const [name, event] of one.all) {
      const [first, concurrent] = await Promise.all([deliver(name, event), deliver(name, event)]);
      const outcomes = [first.outcome, concurrent.outcome].sort();
      expect(outcomes).toEqual(['applied', 'duplicate']);
      const applied = first.outcome === 'applied' ? first : concurrent;
      expect(applied).toMatchObject({ result: 'applied' });
      expect((await deliver(name, event)).outcome).toBe('duplicate');
      // the platform marker gone (FD-14 statement 8: 30 days): the record's key holds
      expect(await markerless(name, event)).toBe('skipped');
    }
    expect(await count('service_history_entries', one.workOrderId)).toBe(1);
    expect(await count('service_history_findings', one.workOrderId)).toBe(2);
    expect(await count('installed_part_projections', one.workOrderId)).toBe(2);
    expect(await count('service_history_outcomes', one.workOrderId)).toBe(2);
  });

  test('AC-1: every delivery order of one job gives the same read', async () => {
    const reads: unknown[] = [];
    const orders: ((j: Job) => readonly (readonly [string, EventEnvelope])[])[] = [
      (j) => j.all, // the natural order
      (j) => [...j.all].reverse(), // outcome supersession reversed, completion before the request
      (j) => [
        // children first, the request link last
        ...j.all.filter(([name]) => name !== SERVICE_REQUESTED_CONSUMER),
        ...j.all.filter(([name]) => name === SERVICE_REQUESTED_CONSUMER),
      ],
    ];
    for (const order of orders) {
      const one = job(await newProperty());
      const sequence = order(one);
      for (const [index, [name, event]] of sequence.entries()) {
        await deliver(name, event);
        if (index < sequence.length - 1) {
          // an entry is absent until both its completion and its request link have arrived
          const partial = await listServiceHistory({ database: db() }, one.propertyId, REQUESTER);
          const both =
            sequence.slice(0, index + 1).some(([n]) => n === WORK_COMPLETED_CONSUMER) &&
            sequence.slice(0, index + 1).some(([n]) => n === SERVICE_REQUESTED_CONSUMER);
          expect(partial.entries.length).toBe(both ? 1 : 0);
        }
      }
      reads.push(
        normalised(await listServiceHistory({ database: db() }, one.propertyId, REQUESTER)),
      );
    }
    expect(reads[1]).toEqual(reads[0]);
    expect(reads[2]).toEqual(reads[0]);
  });

  test('AC-2: the read shows superseded records with their successors, statuses and instants; no actor, no text', async () => {
    const one = job(await newProperty());
    for (const [name, event] of one.all) await deliver(name, event);
    const read = await listServiceHistory({ database: db() }, one.propertyId, REQUESTER);
    const ids = (key: string) =>
      (one.events[key] ?? []).map(([, e]) => {
        const payload = e.payload as Record<string, string>;
        return payload.finding_id ?? payload.installed_part_id ?? payload.service_outcome_id ?? '';
      });
    const [f1, f2] = ids(TECHNICIAN_FINDING_RECORDED_CONSUMER);
    const [p1, p2] = ids(PART_INSTALLED_CONSUMER);
    const [o1, o2] = ids(SERVICE_OUTCOME_RECORDED_CONSUMER);
    expect(read.entries).toHaveLength(1);
    expect(read.next_after).toBeNull();
    expect(read.entries[0]).toEqual({
      work_order_id: one.workOrderId,
      service_request_id: expect.any(String) as string,
      completed_at: '2026-11-27T12:00:00.000Z',
      source_type: 'TECHNICIAN_CONFIRMED',
      findings: [
        {
          finding_id: f1,
          observed_at: '2026-11-27T10:00:00.000Z',
          source_type: 'TECHNICIAN_CONFIRMED',
          status: 'SUPERSEDED',
          superseded_by_finding_id: f2,
        },
        {
          finding_id: f2,
          observed_at: '2026-11-27T10:05:00.000Z',
          source_type: 'TECHNICIAN_CONFIRMED',
          status: 'CURRENT',
          superseded_by_finding_id: null,
        },
      ],
      installed_parts: [
        {
          installed_part_id: p1,
          work_task_id: null,
          quantity: 2,
          installed_at: '2026-11-27T11:00:00.000Z',
          source_type: 'TECHNICIAN_CONFIRMED',
          status: 'SUPERSEDED',
          superseded_by_installed_part_id: p2,
        },
        {
          installed_part_id: p2,
          work_task_id: null,
          quantity: 2,
          installed_at: '2026-11-27T11:10:00.000Z',
          source_type: 'TECHNICIAN_CONFIRMED',
          status: 'CURRENT',
          superseded_by_installed_part_id: null,
        },
      ],
      outcomes: [
        {
          service_outcome_id: o1,
          outcome_code: 'RESOLVED',
          recorded_at: '2026-11-27T13:00:00.000Z',
          status: 'SUPERSEDED',
          superseded_by_outcome_id: o2,
        },
        {
          service_outcome_id: o2,
          outcome_code: 'PARTIALLY_RESOLVED',
          recorded_at: '2026-11-27T13:30:00.000Z',
          status: 'CURRENT',
          superseded_by_outcome_id: null,
        },
      ],
    });
    expect(JSON.stringify(read)).not.toContain(TECHNICIAN);
    expect(JSON.stringify(read)).not.toContain(STAFF);
  });

  test('AC-2: every row records its source, actor, instant, consumed event and recording consumer', async () => {
    const one = job(await newProperty());
    for (const [name, event] of one.all) await deliver(name, event);
    const recordedBy = (name: string) => systemActorId(name, SYSTEM_ACTORS);
    const completed = eventOf(one, WORK_COMPLETED_CONSUMER);
    const entry = await rows(
      'SELECT * FROM home.service_history_entries WHERE work_order_id = $1',
      [one.workOrderId],
    );
    expect(entry).toEqual([
      expect.objectContaining({
        source_type: 'TECHNICIAN_CONFIRMED',
        actor_type: 'user',
        actor_id: TECHNICIAN,
        completed_at: new Date('2026-11-27T12:00:00.000Z'),
        source_event_id: completed.event_id,
        recorded_by: recordedBy(WORK_COMPLETED_CONSUMER),
      }),
    ]);
    const parts = await rows<{ actor_id: string; recorded_by: string; source_type: string }>(
      'SELECT actor_id, recorded_by, source_type FROM home.installed_part_projections WHERE work_order_id = $1',
      [one.workOrderId],
    );
    expect(parts).toEqual([
      {
        actor_id: TECHNICIAN,
        recorded_by: recordedBy(PART_INSTALLED_CONSUMER),
        source_type: 'TECHNICIAN_CONFIRMED',
      },
      {
        actor_id: TECHNICIAN,
        recorded_by: recordedBy(PART_INSTALLED_CONSUMER),
        source_type: 'TECHNICIAN_CONFIRMED',
      },
    ]);
    const outcomes = await rows<{ actor_id: string; recorded_by: string }>(
      'SELECT actor_id, recorded_by FROM home.service_history_outcomes WHERE work_order_id = $1',
      [one.workOrderId],
    );
    expect(outcomes.map((row) => row.actor_id)).toEqual([STAFF, STAFF]);
    expect(new Set(outcomes.map((row) => row.recorded_by))).toEqual(
      new Set([recordedBy(SERVICE_OUTCOME_RECORDED_CONSUMER)]),
    );
  });

  test('D-5: a different copy of a stored record is refused and changes nothing', async () => {
    const one = job(await newProperty());
    for (const [name, event] of one.all) await deliver(name, event);
    const part = eventOf(one, PART_INSTALLED_CONSUMER);
    const altered = {
      ...part,
      event_id: newId(),
      payload: { ...part.payload, quantity: 3 },
    } as EventEnvelope;
    const before = await rows(
      'SELECT * FROM home.installed_part_projections WHERE work_order_id = $1',
      [one.workOrderId],
    );
    await expect(deliver(PART_INSTALLED_CONSUMER, altered)).rejects.toThrow(
      /a delivered installed part differs from the stored installed part/,
    );
    expect(
      await rows('SELECT * FROM home.installed_part_projections WHERE work_order_id = $1', [
        one.workOrderId,
      ]),
    ).toEqual(before);
    // the same record from another event is a duplicate, not a conflict
    const copy = { ...part, event_id: newId() } as EventEnvelope;
    expect(await deliver(PART_INSTALLED_CONSUMER, copy)).toMatchObject({ result: 'skipped' });
    // the error names no value
    const error = await rejection(deliver(PART_INSTALLED_CONSUMER, altered));
    const partId = (part.payload as Record<string, string>).installed_part_id ?? '';
    expect(String(error)).toBe(
      `TypeError: service history: a delivered installed part differs from the stored installed part ${partId}`,
    );
  });

  test('D-7: an archived property is recorded and not read; an unknown property is refused and nothing is written', async () => {
    const archived = job(await newProperty('ARCHIVED'));
    for (const [name, event] of archived.all) await deliver(name, event);
    expect(await count('service_history_entries', archived.workOrderId)).toBe(1);
    expect(
      (await appRejection(listServiceHistory({ database: db() }, archived.propertyId, REQUESTER)))
        .code,
    ).toBe(HOME_PROPERTY_NOT_FOUND.code);
    expect(
      (await appRejection(listServiceHistory({ database: db() }, newId(), REQUESTER))).code,
    ).toBe(HOME_PROPERTY_NOT_FOUND.code);

    const unknown = job(newId());
    const request = eventOf(unknown, SERVICE_REQUESTED_CONSUMER);
    const error = await rejection(deliver(SERVICE_REQUESTED_CONSUMER, request));
    expect(constraintOf(error)).toBe('service_request_links_property_id_fkey');
    const requestId = (request.payload as Record<string, string>).service_request_id ?? '';
    expect(await count('service_request_links', requestId, 'service_request_id')).toBe(0);
    // and the marker was released, so the runner retries it
    expect((await rejection(deliver(SERVICE_REQUESTED_CONSUMER, request))) instanceof Error).toBe(
      true,
    );
  });

  test('D-10: newest first, in pages of the limit, with a cursor; a cursor of another property is refused', async () => {
    const propertyId = await newProperty();
    const total = SERVICE_HISTORY_PAGE_LIMIT + 2;
    const workOrders: string[] = [];
    for (let i = 0; i < total; i += 1) {
      const minute = String(i % 60).padStart(2, '0');
      const hour = String(10 + Math.floor(i / 60)).padStart(2, '0');
      const one = job(propertyId, `2026-11-20T${hour}:${minute}:00.000Z`);
      workOrders.push(one.workOrderId);
      for (const [name, event] of [
        ...(one.events[SERVICE_REQUESTED_CONSUMER] ?? []),
        ...(one.events[WORK_COMPLETED_CONSUMER] ?? []),
      ]) {
        await deliver(name, event);
      }
    }
    const first = await listServiceHistory({ database: db() }, propertyId, REQUESTER);
    expect(first.entries).toHaveLength(SERVICE_HISTORY_PAGE_LIMIT);
    expect(first.entries.map((e) => e.work_order_id)).toEqual(
      [...workOrders].reverse().slice(0, SERVICE_HISTORY_PAGE_LIMIT),
    );
    expect(first.next_after).toBe(first.entries.at(-1)?.work_order_id);
    const second = await listServiceHistory(
      { database: db() },
      propertyId,
      REQUESTER,
      first.next_after ?? undefined,
    );
    expect(second.entries.map((e) => e.work_order_id)).toEqual(workOrders.slice(0, 2).reverse());
    expect(second.next_after).toBeNull();
    const other = job(await newProperty());
    for (const [name, event] of other.all) await deliver(name, event);
    expect(
      (
        await appRejection(
          listServiceHistory({ database: db() }, propertyId, REQUESTER, other.workOrderId),
        )
      ).code,
    ).toBe('HOME_REQUEST_INVALID');
  });

  test("D-10, OD-W7-09 placeholder C: only the request's creator reads an entry; an unlinked entry is never read", async () => {
    const propertyId = await newProperty();
    const OTHER = newId(); // another household member who created a request of their own
    const LATER = newId(); // a member who created nothing, or a later owner of the house
    const mine = job(propertyId, '2026-11-27T12:00:00.000Z', REQUESTER);
    const theirs = job(propertyId, '2026-11-27T13:00:00.000Z', OTHER);
    const unlinked = job(propertyId, '2026-11-27T14:00:00.000Z', REQUESTER);
    for (const [name, event] of [...mine.all, ...theirs.all]) await deliver(name, event);
    // everything of the third job except its request link
    for (const [name, event] of unlinked.all) {
      if (name !== SERVICE_REQUESTED_CONSUMER) await deliver(name, event);
    }
    expect(await count('service_history_entries', unlinked.workOrderId)).toBe(1);
    const read = (user: string, after?: string) =>
      listServiceHistory({ database: db() }, propertyId, user, after);
    expect((await read(REQUESTER)).entries.map((e) => e.work_order_id)).toEqual([mine.workOrderId]);
    expect((await read(OTHER)).entries.map((e) => e.work_order_id)).toEqual([theirs.workOrderId]);
    expect(await read(LATER)).toEqual({ property_id: propertyId, entries: [], next_after: null });
    // a cursor naming another creator's entry, or the unlinked one, is no position
    for (const [user, workOrder] of [
      [LATER, mine.workOrderId],
      [REQUESTER, theirs.workOrderId],
      [REQUESTER, unlinked.workOrderId],
    ] as const) {
      expect((await appRejection(read(user, workOrder))).code).toBe('HOME_REQUEST_INVALID');
    }
    // the requesting user is required: a missing or malformed id is a programming error
    await expect(
      listServiceHistory({ database: db() }, propertyId, undefined as unknown as string),
    ).rejects.toThrow(TypeError);
    await expect(read('not-a-uuid')).rejects.toThrow(TypeError);
    // the creator is stored on the link only
    const links = await rows<{ requester_user_id: string }>(
      'SELECT requester_user_id FROM home.service_request_links WHERE property_id = $1',
      [propertyId],
    );
    expect(links.map((row) => row.requester_user_id).sort()).toEqual([REQUESTER, OTHER].sort());
  });

  test('D-11: the tables refuse UPDATE, DELETE and TRUNCATE, and each table holds exactly its pinned columns', async () => {
    const one = job(await newProperty());
    for (const [name, event] of one.all) await deliver(name, event);
    for (const table of TABLES) {
      await expect(rows(`UPDATE home.${table} SET recorded_at = now()`)).rejects.toThrow();
      await expect(rows(`DELETE FROM home.${table}`)).rejects.toThrow();
      await expect(rows(`TRUNCATE home.${table}`)).rejects.toThrow();
    }
    const columns = await rows<{ table_name: string; column_name: string; data_type: string }>(
      `SELECT table_name, column_name, data_type FROM information_schema.columns
       WHERE table_schema = 'home' AND table_name = ANY($1::text[]) ORDER BY table_name, ordinal_position`,
      [`{${TABLES.join(',')}}`],
    );
    const byTable: Record<string, string[]> = {};
    for (const c of columns) (byTable[c.table_name] ??= []).push(`${c.column_name} ${c.data_type}`);
    // Every column, in order, with its type: an added column (a person reference, a text, a part
    // identifier) fails here. The only person references are actor_id on every table and
    // requester_user_id on the request link (pseudonymous; G-HOME-008-2).
    const UUID = 'uuid';
    const AT = 'timestamp with time zone';
    const provenance = [
      `actor_type text`,
      `actor_id ${UUID}`,
      `source_event_id ${UUID}`,
      `recorded_by ${UUID}`,
      `recorded_at ${AT}`,
    ];
    expect(byTable).toEqual({
      service_request_links: [
        `service_request_id ${UUID}`,
        `property_id ${UUID}`,
        `requester_user_id ${UUID}`,
        `requested_at ${AT}`,
        ...provenance,
      ],
      service_history_entries: [
        `work_order_id ${UUID}`,
        `service_request_id ${UUID}`,
        `technician_completion_id ${UUID}`,
        `completed_at ${AT}`,
        'source_type text',
        ...provenance,
      ],
      service_history_findings: [
        `finding_id ${UUID}`,
        `work_order_id ${UUID}`,
        `observed_at ${AT}`,
        `supersedes_finding_id ${UUID}`,
        'source_type text',
        ...provenance,
      ],
      installed_part_projections: [
        `installed_part_id ${UUID}`,
        `work_order_id ${UUID}`,
        `work_task_id ${UUID}`,
        'quantity integer',
        `installed_at ${AT}`,
        `supersedes_installed_part_id ${UUID}`,
        'source_type text',
        ...provenance,
      ],
      service_history_outcomes: [
        `service_outcome_id ${UUID}`,
        `work_order_id ${UUID}`,
        'outcome_code text',
        `recorded_at_source ${AT}`,
        `supersedes_outcome_id ${UUID}`,
        ...provenance,
      ],
    });
  });
});
