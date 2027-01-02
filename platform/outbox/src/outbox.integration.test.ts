import { SecretValue } from '@fixora/platform-config';
import {
  type Database,
  type QueryRow,
  createDatabase,
  databaseSection,
} from '@fixora/platform-database';
import {
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
  migrationSql,
} from '@fixora/platform-database/testing';
import { type AppError, isAppError } from '@fixora/platform-errors';
import { loadEventContracts } from '@fixora/platform-events';
import { createLogger, createMemorySink, runWithContext } from '@fixora/platform-observability';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { readOutboxBacklog } from './backlog.js';
import { type Outbox, type OutboxEventInput, createOutbox } from './outbox.js';

/** The test-only probe table of the AC-01 sample operation, in a marked approved schema. */
const PROBE_TABLE = 'operations.evt002_probe_order';

/**
 * Real PostgreSQL proof of FIX-EVT-002 (AC-01, AC-03) against the dedicated test database named by
 * `DATABASE_URL`, under the marker guard shared with the database and audit suites. Fails closed:
 * no variable, an invalid URL, an unreachable server or an approved schema without the test marker
 * fails the suite; nothing is skipped. Everything the suite creates is removed afterwards. The
 * contracts are the repository's real `contracts/events`.
 */
const UNSET =
  'DATABASE_URL must name the dedicated integration-test database (postgres://...); the FIX-EVT-002 integration suite fails closed without it';

function testDatabaseUrl(): string {
  const raw = process.env.DATABASE_URL;
  if (raw === undefined || raw === '') throw new Error(UNSET);
  const outcome = databaseSection.fields.DATABASE_URL.spec.parse(raw);
  if (!outcome.ok) throw new Error(`DATABASE_URL ${outcome.reason}; ${UNSET}`);
  return outcome.value;
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected a rejection');
}

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

const IDS = Object.freeze({
  user: '4d2c1b1a-0c9e-4a7f-8e2b-00000000d010',
  actor: '4d2c1b1a-0c9e-4a7f-8e2b-00000000d020',
  market: '9b8a7c6d-5e4f-4a3b-8c2d-00000000d200',
});

const correlation = (n: number) =>
  `7c1d3e5f-2a4b-4c6d-8e0f-0000000000${String(n).padStart(2, '0')}`;

const consentGranted = (overrides: Partial<OutboxEventInput> = {}): OutboxEventInput => ({
  event_type: 'fixora.customer_identity.consent_granted',
  event_version: 1,
  producer: 'customer-identity',
  aggregate_type: 'User',
  aggregate_id: IDS.user,
  occurred_at: new Date('2026-10-31T09:15:00Z'),
  actor_type: 'user',
  actor_id: IDS.actor,
  market_id: null,
  causation_id: null,
  payload: {
    user_id: IDS.user,
    household_id: null,
    consent_type: 'marketing',
    scope: 'homeowner_account',
    status: 'granted',
    effective_at: '2026-10-31T09:15:00Z',
  },
  ...overrides,
});

interface OutboxRow extends QueryRow {
  readonly id: string;
  readonly event_type: string;
  readonly event_version: number;
  readonly aggregate_type: string;
  readonly aggregate_id: string;
  readonly payload_json: unknown;
  readonly metadata_json: unknown;
  readonly occurred_at: Date;
  readonly recorded_at: Date;
  readonly published_at: Date | null;
  readonly attempt_count: number;
  readonly last_error: string | null;
  readonly correlation_id: string;
  readonly causation_id: string | null;
  readonly market_id: string | null;
  readonly actor_type: string;
  readonly actor_id: string;
}

describe('FIX-EVT-002 transactional outbox against a real PostgreSQL', () => {
  const sink = createMemorySink();
  const logger = createLogger({
    identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
    sink,
    level: 'debug',
  });
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  let outbox: Outbox | undefined;

  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };
  const adm = (): DatabaseTestAdmin => {
    if (admin === undefined) throw new Error('admin not initialised');
    return admin;
  };
  const box = (): Outbox => {
    if (outbox === undefined) throw new Error('outbox not initialised');
    return outbox;
  };
  const openOrder = (id: string) =>
    adm().rows(`INSERT INTO ${PROBE_TABLE} (id, state) VALUES ($1, 'open') RETURNING id`, [id]);
  const orderState = async (id: string) =>
    (await adm().rows<{ state: string }>(`SELECT state FROM ${PROBE_TABLE} WHERE id = $1`, [id]))[0]
      ?.state;
  const outboxRows = (correlationId: string) =>
    adm().rows<OutboxRow>(
      'SELECT * FROM platform.outbox_events WHERE correlation_id = $1 ORDER BY recorded_at, id',
      [correlationId],
    );

  /** The AC-01 sample operation: change the probe row and append the event in ONE transaction. */
  const completeOrder = (orderId: string, input: OutboxEventInput, afterAppend?: () => void) =>
    db().transaction(async (tx) => {
      const changed = await tx.query(
        `UPDATE ${PROBE_TABLE} SET state = 'completed' WHERE id = $1 AND state = 'open'`,
        [orderId],
      );
      if (changed.rowCount !== 1) throw new Error('probe order is not open');
      const event = await box().append(tx, input);
      afterAppend?.();
      return event;
    });

  beforeAll(async () => {
    const url = testDatabaseUrl();
    database = createDatabase({
      lockWaitMs: 'none',
      config: { DATABASE_URL: new SecretValue(url) },
      logger,
    });
    admin = createDatabaseTestAdmin(database, {
      migrations: [
        migrationSql('0003_outbox-events.sql'),
        migrationSql('0005_outbox-dispatch.sql'),
      ],
      probeTables: [{ name: PROBE_TABLE, columns: 'id text PRIMARY KEY, state text NOT NULL' }],
      tables: ['platform.job_failures', 'platform.outbox_events'],
      functions: ['platform.outbox_events_event_immutable()'],
    });
    await admin.assertDedicated(); // unreachable server or foreign data: rejects here, explicitly
    await admin.tearDown(); // leftovers of an interrupted run, under the marker guard
    await admin.setUp();
    outbox = createOutbox({ contracts: loadEventContracts({ repositoryRoot }) });
  });

  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  test('AC-01: the state change and the outbox row commit together, and the row equals the returned envelope', async () => {
    await openOrder('order-ac01');
    const event = await runWithContext({ correlation_id: correlation(1) }, () =>
      completeOrder('order-ac01', consentGranted({ market_id: IDS.market })),
    );
    expect(await orderState('order-ac01')).toBe('completed');
    const rows = await outboxRows(correlation(1));
    expect(rows).toHaveLength(1);
    const row = rows[0];
    if (row === undefined) throw new Error('no row');
    expect(row.id).toBe(event.event_id);
    expect(row.event_type).toBe(event.event_type);
    expect(row.event_version).toBe(1);
    expect(row.aggregate_type).toBe('User');
    expect(row.aggregate_id).toBe(event.aggregate_id);
    expect(row.payload_json).toEqual(event.payload);
    expect(row.metadata_json).toEqual(event.metadata);
    expect(row.occurred_at.toISOString()).toBe(event.occurred_at);
    expect(row.recorded_at.toISOString()).toBe(event.recorded_at);
    expect(row.published_at).toBeNull();
    expect(row.attempt_count).toBe(0);
    expect(row.last_error).toBeNull();
    expect(row.correlation_id).toBe(correlation(1));
    expect(row.causation_id).toBeNull();
    expect(row.market_id).toBe(IDS.market);
    expect(row.actor_type).toBe('user');
    expect(row.actor_id).toBe(IDS.actor);
  });

  test('AC-01: an event the contracts refuse rolls the state change back with it; nothing is stored', async () => {
    await openOrder('order-reject');
    const error = await runWithContext({ correlation_id: correlation(2) }, () =>
      rejection(completeOrder('order-reject', consentGranted({ payload: { user_id: IDS.user } }))),
    );
    expect(isAppError(error) && error.code).toBe('EVENT_CONTRACT_VIOLATION');
    expect(await orderState('order-reject')).toBe('open');
    expect(await outboxRows(correlation(2))).toHaveLength(0);
  });

  test('AC-01: a failure after the append rolls the appended row back with the state change', async () => {
    await openOrder('order-fail');
    const error = await runWithContext({ correlation_id: correlation(3) }, () =>
      rejection(
        completeOrder('order-fail', consentGranted(), () => {
          throw new Error('fixture: a later step failed');
        }),
      ),
    );
    expect((error as Error).message).toContain('a later step failed');
    expect(await orderState('order-fail')).toBe('open');
    expect(await outboxRows(correlation(3))).toHaveLength(0);
  });

  test('AC-03: a duplicate event_id is a constraint violation, and the second transaction is rolled back', async () => {
    const fixed = createOutbox({
      contracts: loadEventContracts({ repositoryRoot }),
      generateId: () => '0f6a9a3e-6c2b-4f0e-9b1a-00000000dead',
    });
    await openOrder('order-dup-1');
    await openOrder('order-dup-2');
    const append = (orderId: string) =>
      db().transaction(async (tx) => {
        await tx.query(`UPDATE ${PROBE_TABLE} SET state = 'completed' WHERE id = $1`, [orderId]);
        return fixed.append(tx, consentGranted());
      });
    await runWithContext({ correlation_id: correlation(4) }, () => append('order-dup-1'));
    const error = await runWithContext({ correlation_id: correlation(5) }, () =>
      rejection(append('order-dup-2')),
    );
    expect(isAppError(error)).toBe(true);
    expect((error as AppError).code).toBe('DATABASE_CONSTRAINT_VIOLATION');
    expect(await orderState('order-dup-2')).toBe('open');
    expect(await outboxRows(correlation(5))).toHaveLength(0);
  });

  test('AC-03: the event columns of a stored row are immutable; the delivery columns are not', async () => {
    await openOrder('order-immutable');
    const event = await runWithContext({ correlation_id: correlation(6) }, () =>
      completeOrder('order-immutable', consentGranted()),
    );
    const id = event.event_id;
    const change = (sql: string) => rejection(db().transaction((tx) => tx.query(sql, [id])));
    for (const sql of [
      "UPDATE platform.outbox_events SET payload_json = '{}' WHERE id = $1",
      "UPDATE platform.outbox_events SET event_type = 'fixora.commerce.payment_captured' WHERE id = $1",
      'UPDATE platform.outbox_events SET occurred_at = now() WHERE id = $1',
      "UPDATE platform.outbox_events SET causation_id = '7c1d3e5f-2a4b-4c6d-8e0f-000000000099' WHERE id = $1",
    ]) {
      const error = await change(sql);
      expect(isAppError(error) && error.code, sql).toBe('DATABASE_STATEMENT_FAILED');
    }
    await db().transaction((tx) =>
      tx.query(
        "UPDATE platform.outbox_events SET published_at = now(), attempt_count = 1, last_error = 'fixture' WHERE id = $1",
        [id],
      ),
    );
    const after = (await outboxRows(correlation(6)))[0];
    expect(after?.published_at).not.toBeNull();
    expect(after?.attempt_count).toBe(1);
    expect(after?.last_error).toBe('fixture');
    expect(after?.payload_json).toEqual(event.payload);
  });

  test('the backlog counts unpublished rows with the oldest recorded time, and shrinks as rows are published', async () => {
    const before = await db().transaction((tx) => readOutboxBacklog(tx));
    await openOrder('order-backlog-1');
    await openOrder('order-backlog-2');
    const first = await runWithContext({ correlation_id: correlation(7) }, () =>
      completeOrder('order-backlog-1', consentGranted()),
    );
    await runWithContext({ correlation_id: correlation(7) }, () =>
      completeOrder('order-backlog-2', consentGranted()),
    );
    const during = await db().transaction((tx) => readOutboxBacklog(tx));
    expect(during.unpublished).toBe(before.unpublished + 2);
    const oldest = during.oldestUnpublishedRecordedAt;
    if (oldest === null) throw new Error('an unpublished row exists, so the oldest time is set');
    expect(oldest.getTime()).toBeLessThanOrEqual(new Date(first.recorded_at).getTime());
    await db().transaction((tx) =>
      tx.query('UPDATE platform.outbox_events SET published_at = now() WHERE correlation_id = $1', [
        correlation(7),
      ]),
    );
    const after = await db().transaction((tx) => readOutboxBacklog(tx));
    expect(after.unpublished).toBe(before.unpublished);
    if (before.unpublished === 0) expect(after.oldestUnpublishedRecordedAt).toBeNull();
  });

  test('outside a unit of work nothing is sent and nothing changes', async () => {
    await openOrder('order-nocontext');
    const error = await rejection(completeOrder('order-nocontext', consentGranted()));
    expect(error).toBeInstanceOf(TypeError);
    expect(await orderState('order-nocontext')).toBe('open');
  });
});
