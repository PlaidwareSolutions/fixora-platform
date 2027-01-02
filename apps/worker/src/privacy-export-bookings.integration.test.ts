import { randomUUID } from 'node:crypto';

import { createCustomerIdentityWorker } from '@fixora/domain-customer-identity/application';
import { NEVER_CANCELLED } from '@fixora/platform-adapters';
import { SecretValue } from '@fixora/platform-config';
import { type Database, createDatabase } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { findRepositoryRoot, loadEventContracts } from '@fixora/platform-events';
import { deliverEvent } from '@fixora/platform-idempotency';
import {
  NOOP_TELEMETRY,
  createLogger,
  createMemorySink,
  runWithContext,
} from '@fixora/platform-observability';
import { createOutbox } from '@fixora/platform-outbox';
import { createPrivacyExportStorage } from '@fixora/platform-storage';
import { createMemoryObjectBytesStore } from '@fixora/platform-storage/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import { createBookingExportConsumers } from './bootstrap.js';
import {
  type Column,
  type PlantOverride,
  createPlanter,
  plantedId,
  readColumns,
} from './test-support/privacy-drill-planter.js';
import type { SyntheticPerson } from './test-support/privacy-drill-search.js';

/**
 * FIX-PROD-005 plan section 17: what the two sections about a booking hold, and when. The
 * rows are planted; the consumers, their reads and Customer & Identity's answer are the real ones.
 */

type Section = Record<string, unknown> & {
  readonly service_requests: readonly Record<string, unknown>[];
  readonly jobs: readonly Record<string, unknown>[];
  readonly problem_reports: readonly Record<string, unknown>[];
};
type Set = NonNullable<PlantOverride['set']>;

const REQUESTS = 'fulfillment.service_requests';
const WORK_ORDERS = 'service.work_orders';
const AT = '2026-01-02T00:00:00.000Z';

const personOf = (marker: string): SyntheticPerson => {
  const userId = randomUUID();
  return {
    userId,
    subject: `subject-${userId}`,
    email: `${marker}@example.test`,
    phone: '+15555550100',
    street: `${marker} Street`,
    marker,
  };
};

describe('FIX-PROD-005 plan section 17: requests, jobs and problem reports in the copy', () => {
  const logger = createLogger({
    identity: {
      service_name: 'fixora-worker',
      service_version: 'test',
      environment: 'development',
    },
    sink: createMemorySink(),
    level: 'debug',
  });
  const outbox = createOutbox({
    contracts: loadEventContracts({ repositoryRoot: findRepositoryRoot(process.cwd()) ?? '' }),
  });
  let database: Database;
  let admin: DatabaseTestAdmin;
  let columns: ReadonlyMap<string, readonly Column[]>;
  let me: SyntheticPerson;
  let partner: SyntheticPerson;

  beforeAll(async () => {
    const url = process.env.DATABASE_URL;
    if (url === undefined || url === '') throw new Error('DATABASE_URL must be set');
    database = createDatabase({
      lockWaitMs: 'none',
      config: { DATABASE_URL: new SecretValue(url) },
      logger,
    });
    admin = createDatabaseTestAdmin(database, {
      applyBundledMigrations: true,
      tables: BUNDLED_MIGRATION_TABLES,
      functions: BUNDLED_MIGRATION_FUNCTIONS,
    });
    await admin.assertDedicated();
    await admin.tearDown();
    await admin.setUp();
    columns = await readColumns((sql, params = []) => admin.rows(sql, [...params]));
  });
  afterAll(async () => {
    try {
      await admin.tearDown();
    } finally {
      await database.close();
    }
  });

  /** Plants rows with triggers and foreign keys off, as the drill does. */
  const plantAll = (rows: readonly (readonly [SyntheticPerson, string, Set?])[]) =>
    database.transaction(async (tx) => {
      await tx.query('SET LOCAL session_replication_role = replica');
      const plant = createPlanter(
        async <Row extends Record<string, unknown>>(
          sql: string,
          params: readonly (string | number | boolean | null)[] = [],
        ) => [...(await tx.query<Row>(sql, [...params])).rows],
        columns,
      );
      for (const [person, table, set = {}] of rows) await plant(person, table, { set });
    });

  const changed = (sql: string, id: string) =>
    database.transaction(async (tx) => {
      await tx.query('SET LOCAL session_replication_role = replica');
      expect((await tx.query(sql, [id])).rowCount).toBe(1);
    });

  /** The person's two sections, as one object. */
  async function copyOf(
    person: SyntheticPerson,
    state: 'open' | 'closed' = 'open',
  ): Promise<{ readonly text: string; readonly section: Section }> {
    const storage = createPrivacyExportStorage(createMemoryObjectBytesStore());
    const exportId = randomUUID();
    const { openHomes } = createCustomerIdentityWorker({
      database,
      logger,
      telemetry: NOOP_TELEMETRY,
      outbox,
      accountDeletion: { intervalMs: 3_600_000, runBoundMs: 60_000 },
    });
    const consumers = createBookingExportConsumers(
      { storage, storageTimeoutMs: 5_000, exportState: () => Promise.resolve(state) },
      openHomes,
    );
    const at = new Date().toISOString();
    for (const consumer of consumers) {
      await runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
        deliverEvent((work) => database.transaction(work), consumer, {
          event_id: randomUUID(),
          event_type: 'fixora.customer_identity.privacy_export_requested',
          event_version: 1,
          aggregate_type: 'ExportRequest',
          aggregate_id: exportId,
          occurred_at: at,
          recorded_at: at,
          actor_type: 'user',
          actor_id: person.userId,
          market_id: null,
          correlation_id: randomUUID(),
          causation_id: null,
          payload: { export_id: exportId, user_id: person.userId },
          metadata: { producer: 'customer-identity', schema: 'test' },
        }),
      );
    }
    let text = '';
    let section = {};
    for (const name of ['marketplace-fulfillment.json', 'service-execution.json']) {
      const bytes = await storage.read(exportId, name, {
        correlationId: randomUUID(),
        cancellation: NEVER_CANCELLED,
      });
      if (bytes === undefined) continue;
      const part = new TextDecoder().decode(bytes);
      text += part;
      section = { ...section, ...(JSON.parse(part) as object) };
    }
    return { text, section: section as Section };
  }

  const id = (table: string, person = me): string => plantedId(person, table);
  /** Whoever worked on the job: a technician and a member of staff, in every column that names one. */
  let technicianId: string;
  let staffId: string;
  /** The ids of the records, so that a test can name each row it plants or expects. */
  let ids: Record<'version2' | 'finding2' | 'part2' | 'outcome2', string>;
  /** A home both live in, and `me`'s completed job there. */
  beforeEach(async () => {
    technicianId = randomUUID();
    staffId = randomUUID();
    ids = {
      version2: randomUUID(),
      finding2: randomUUID(),
      part2: randomUUID(),
      outcome2: randomUUID(),
    };
    me = personOf(`me${randomUUID().slice(0, 8)}`);
    partner = personOf(`partner${randomUUID().slice(0, 8)}`);
    const household = randomUUID();
    const property = id('home.properties');
    const staff = { technician_id: technicianId };
    await plantAll([
      ...[me, partner].flatMap((person) => [
        [person, 'identity.users', { id: '{person}', status: 'ACTIVE' }] as const,
        [person, 'identity.household_members', { household_id: household }] as const,
      ]),
      [
        me,
        'identity.property_access_grants',
        {
          grantee_type: 'household',
          household_id: household,
          user_id: null,
          property_id: property,
        },
      ],
      [
        me,
        REQUESTS,
        { property_id: property, postal_code: '77406', requested_at: AT, state_changed_at: AT },
      ],
      [me, 'fulfillment.appointments', staff],
      [me, 'fulfillment.job_offers', staff],
      [me, 'fulfillment.assignments', staff],
      [me, WORK_ORDERS, { ...staff, state: 'COMPLETED', state_changed_at: AT }],
      [
        me,
        'service.scope_versions',
        {
          version_number: 1,
          work_description: 'Change the valve',
          authored_by_technician_id: technicianId,
          created_at: AT,
        },
      ],
      [
        me,
        'service.scope_versions',
        {
          id: ids.version2,
          version_number: 2,
          based_on_scope_version_id: id('service.scope_versions'),
          work_description: 'Change the valve and the hose',
          authored_by_technician_id: technicianId,
          created_at: AT,
        },
      ],
      [
        me,
        'service.scope_version_prices',
        {
          scope_version_id: ids.version2,
          work_order_id: id(WORK_ORDERS),
          total_minor: 18_500,
          currency: 'USD',
        },
      ],
      ...(['LABOR', 'MATERIALS'] as const).map(
        (kind) =>
          [
            me,
            'service.scope_version_price_lines',
            {
              id: randomUUID(),
              scope_version_id: ids.version2,
              line_kind: kind,
              amount_minor: kind === 'LABOR' ? 12_000 : 6_500,
              currency: 'USD',
            },
          ] as const,
      ),
      [
        me,
        'service.scope_changes',
        {
          base_scope_version_id: id('service.scope_versions'),
          proposed_scope_version_id: ids.version2,
          requested_by_technician_id: technicianId,
          requested_at: AT,
          status: 'APPROVED',
          decided_by_user_id: staffId,
          decided_at: AT,
        },
      ],
      [me, 'service.technician_findings', { ...staff, description: 'The first reading' }],
      [
        me,
        'service.technician_findings',
        {
          ...staff,
          id: ids.finding2,
          description: 'The corrected reading',
          supersedes_finding_id: id('service.technician_findings'),
        },
      ],
      [
        me,
        'service.installed_parts',
        { installed_by_technician_id: technicianId, description: 'The part written down first' },
      ],
      [
        me,
        'service.installed_parts',
        {
          id: ids.part2,
          installed_by_technician_id: technicianId,
          description: 'A new valve',
          supersedes_installed_part_id: id('service.installed_parts'),
        },
      ],
      [
        me,
        'service.service_outcomes',
        { recorded_by_actor_id: staffId, summary: 'The result written down first' },
      ],
      [
        me,
        'service.service_outcomes',
        {
          id: ids.outcome2,
          recorded_by_actor_id: staffId,
          summary: 'It works again',
          supersedes_outcome_id: id('service.service_outcomes'),
        },
      ],
      [me, 'service.work_tasks', { description: 'An inner task' }],
      [me, 'service.customer_concerns', { statement: 'It drips again', reported_at: AT }],
    ]);
  });

  test('the person who booked gets the request, its appointment, the finished job and their report', async () => {
    const { section, text } = await copyOf(me);
    expect(section.service_requests).toEqual([
      {
        service_request_id: id(REQUESTS),
        trade_code: expect.any(String) as string,
        postal_code: '77406',
        requested_at: AT,
        state: expect.any(String) as string,
        state_changed_at: AT,
        appointments: [
          {
            appointment_id: id('fulfillment.appointments'),
            state: expect.any(String) as string,
            window_starts_at: null,
            window_ends_at: null,
          },
        ],
      },
    ]);
    expect(section.jobs).toHaveLength(1);
    expect(Object.keys(section.jobs[0] ?? {})).toEqual([
      'work_order_id',
      'service_request_id',
      'state',
      'state_changed_at',
      'scope_versions',
      'scope_changes',
      'findings',
      'installed_parts',
      'outcome',
    ]);
    const job = section.jobs[0] as Record<string, readonly Record<string, unknown>[]>;
    // both versions of the scope, and the change between them with its decision
    expect(job.scope_versions).toMatchObject([
      { version_number: 1, work_description: 'Change the valve' },
      { version_number: 2, work_description: 'Change the valve and the hose' },
    ]);
    expect(job.scope_changes).toMatchObject([{ status: 'APPROVED', decided_at: AT }]);
    // of a finding, a part and the outcome the last one only, as in the app: not what it replaced
    expect(job.findings).toMatchObject([
      { id: ids.finding2, description: 'The corrected reading' },
    ]);
    expect(job.installed_parts).toMatchObject([{ id: ids.part2, description: 'A new valve' }]);
    expect(job.outcome).toMatchObject({ id: ids.outcome2, summary: 'It works again' });
    expect(text).not.toMatch(/The first reading|written down first/);
    expect(section.problem_reports).toEqual([
      {
        problem_report_id: id('service.customer_concerns'),
        work_order_id: id(WORK_ORDERS),
        statement: 'It drips again',
        reported_at: AT,
      },
    ]);
    expect(text).not.toContain('An inner task');
  });

  test('every record of a job has exactly the fields the app shows, and nobody else is in the text', async () => {
    const { section, text } = await copyOf(me);
    const [job] = section.jobs;
    if (job === undefined) throw new Error('the copy holds no job');
    const fieldsOf = (value: unknown): string[][] =>
      (Array.isArray(value) ? (value as object[]) : [value as object]).map((row) =>
        Object.keys(row).sort(),
      );
    const version = [
      'based_on_scope_version_id',
      'created_at',
      'id',
      'price',
      'version_number',
      'work_description',
      'work_order_id',
    ];
    expect(fieldsOf(job.scope_versions)).toEqual([version, version]);
    // the price inside a version too: its amounts and nothing else
    expect((job.scope_versions as { price: unknown }[]).map(({ price }) => price)).toEqual([
      null,
      {
        total: { amount_minor: 18_500, currency: 'USD' },
        lines: [
          { kind: 'LABOR', amount: { amount_minor: 12_000, currency: 'USD' } },
          { kind: 'MATERIALS', amount: { amount_minor: 6_500, currency: 'USD' } },
        ],
      },
    ]);
    expect(fieldsOf(job.scope_changes)).toEqual([
      [
        'base_scope_version_id',
        'decided_at',
        'id',
        'proposed_scope_version_id',
        'requested_at',
        'status',
        'version',
        'work_order_id',
      ],
    ]);
    expect(fieldsOf(job.findings)).toEqual([
      [
        'description',
        'id',
        'observed_at',
        'recorded_at',
        'source_type',
        'supersedes_finding_id',
        'work_order_id',
      ],
    ]);
    expect(fieldsOf(job.installed_parts)).toEqual([
      [
        'description',
        'equipment_id',
        'id',
        'installed_at',
        'manufacturer',
        'model_number',
        'quantity',
        'serial_number',
        'supersedes_installed_part_id',
        'work_order_id',
        'work_task_id',
      ],
    ]);
    expect(fieldsOf(job.outcome)).toEqual([
      ['id', 'outcome_code', 'recorded_at', 'summary', 'supersedes_outcome_id', 'work_order_id'],
    ]);
    // the values as well: the technician, the staff member, the company side and the home
    for (const [who, value] of Object.entries({
      technician: technicianId,
      staff: staffId,
      assignment: id('fulfillment.assignments'),
      offer: id('fulfillment.job_offers'),
      home: id('home.properties'),
      'other member': partner.userId,
      'other member’s words': partner.marker,
    })) {
      expect(text, who).not.toContain(value);
    }
  });

  test('findings, parts and the outcome wait until the work is completed', async () => {
    await changed(
      "UPDATE service.work_orders SET state = 'IN_PROGRESS' WHERE id = $1",
      id(WORK_ORDERS),
    );
    const { section } = await copyOf(me);
    expect(section.jobs).toHaveLength(1);
    expect(Object.keys(section.jobs[0] ?? {})).toEqual([
      'work_order_id',
      'service_request_id',
      'state',
      'state_changed_at',
      'scope_versions',
      'scope_changes',
    ]);
  });

  test.each([
    ['taken back', 'UPDATE identity.property_access_grants SET revoked_at = now() WHERE id = $1'],
    [
      'made to the person directly, which opens nothing in the app',
      `UPDATE identity.property_access_grants
          SET grantee_type = 'user', household_id = NULL,
              user_id = (SELECT requester_user_id FROM fulfillment.service_requests r
                          WHERE r.property_id = property_access_grants.property_id)
        WHERE id = $1`,
    ],
  ])('an access to the home that was %s gives no job', async (_what, change) => {
    await changed(change, id('identity.property_access_grants'));
    const { section } = await copyOf(me);
    expect(section.jobs).toEqual([]);
    expect(section.service_requests.map((request) => Object.keys(request))).toEqual([
      ['service_request_id', 'trade_code', 'postal_code', 'requested_at'],
    ]);
  });

  test('G-ID-009-4: the questions Fixora asked in the app are in the copy with their answers, and nobody who asked', async () => {
    const attempts = 'fulfillment.dispatch_attempts';
    const row = (attempt_number: number, outcome_code: string, actor_user_id: string) =>
      [
        me,
        attempts,
        {
          id: randomUUID(),
          mode: 'MANUAL',
          attempt_number,
          outcome_code,
          actor_user_id,
          attempted_at: AT,
        },
      ] as const;
    await plantAll([
      row(1, 'APP_QUESTION_ASKED', staffId),
      row(2, 'APP_QUESTION_KEEP_LOOKING', me.userId),
      row(3, 'HOMEOWNER_PHONE_NOT_REACHED', staffId),
      row(4, 'APP_QUESTION_ASKED', staffId),
    ]);
    const answered = {
      question: 'KEEP_LOOKING_FOR_A_TECHNICIAN',
      asked_at: AT,
      answer: 'KEEP_LOOKING',
      answered_at: AT,
    };
    const waiting = { ...answered, answer: null, answered_at: null };
    const open = await copyOf(me);
    expect(open.section.service_requests).toMatchObject([
      { questions_from_fixora: [answered, waiting] },
    ]);
    // no staff id, no code of a try to reach them, not even that there was one
    expect(open.text).not.toContain(staffId);
    expect(open.text).not.toMatch(/HOMEOWNER_PHONE|NOT_REACHED/);
    expect((await copyOf(partner)).text).not.toContain('KEEP_LOOKING');
    // after the home is closed to them only their own word is left
    await changed("UPDATE identity.users SET status = 'CLOSED' WHERE id = $1", me.userId);
    expect((await copyOf(me)).section.service_requests).toMatchObject([
      { questions_from_fixora: [answered] },
    ]);
  });

  test('another member of the same household gets none of it', async () => {
    const { section } = await copyOf(partner);
    expect(section).toMatchObject({ service_requests: [], jobs: [], problem_reports: [] });
  });

  test.each([
    [
      'left the household',
      'UPDATE identity.household_members SET ended_at = now() WHERE user_id = $1',
    ],
    ['closed the account', "UPDATE identity.users SET status = 'CLOSED' WHERE id = $1"],
  ])('somebody who %s gets only what they wrote themselves', async (_what, change) => {
    await changed(change, me.userId);
    const { section } = await copyOf(me);
    expect(section.jobs).toEqual([]);
    expect(section.service_requests).toEqual([
      {
        service_request_id: id(REQUESTS),
        trade_code: expect.any(String) as string,
        postal_code: '77406',
        requested_at: AT,
      },
    ]);
    expect(section.problem_reports).toMatchObject([{ statement: 'It drips again' }]);
  });

  test('a copy that is no longer wanted gets no file', async () => {
    expect((await copyOf(me, 'closed')).text).toBe('');
  });
});
