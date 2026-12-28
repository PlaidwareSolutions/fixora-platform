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
 * FIX-PROD-005 plan section 17 (proposed): what the two sections about a booking hold, and when. The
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
    database = createDatabase({ config: { DATABASE_URL: new SecretValue(url) }, logger });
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
  /** A home both live in, and `me`'s completed job there. */
  beforeEach(async () => {
    me = personOf(`me${randomUUID().slice(0, 8)}`);
    partner = personOf(`partner${randomUUID().slice(0, 8)}`);
    const household = randomUUID();
    const property = id('home.properties');
    const staff = { technician_id: randomUUID() };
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
      [me, 'fulfillment.appointments'],
      [me, 'fulfillment.job_offers', staff],
      [me, 'fulfillment.assignments', staff],
      [me, WORK_ORDERS, { state: 'COMPLETED', state_changed_at: AT }],
      [me, 'service.scope_versions'],
      [me, 'service.technician_findings', { description: 'The first reading' }],
      [
        me,
        'service.technician_findings',
        {
          id: randomUUID(),
          description: 'The corrected reading',
          supersedes_finding_id: id('service.technician_findings'),
        },
      ],
      [me, 'service.installed_parts', { description: 'A new valve' }],
      [me, 'service.service_outcomes', { summary: 'It works again' }],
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
    // the correction, not the reading it replaced, as in the app
    expect(section.jobs[0]?.findings).toMatchObject([{ description: 'The corrected reading' }]);
    expect(section.jobs[0]?.installed_parts).toMatchObject([{ description: 'A new valve' }]);
    expect(section.jobs[0]?.outcome).toMatchObject({ summary: 'It works again' });
    expect(section.problem_reports).toEqual([
      {
        problem_report_id: id('service.customer_concerns'),
        work_order_id: id(WORK_ORDERS),
        statement: 'It drips again',
        reported_at: AT,
      },
    ]);
    expect(text).not.toContain('An inner task');
    expect(text).not.toMatch(
      /technician_id|contractor|assignment|offer|object_key|_by_|property_id/,
    );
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
