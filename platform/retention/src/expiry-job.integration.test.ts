import { readAuditEvents } from '@fixora/platform-audit/testing';
import { SecretValue } from '@fixora/platform-config';
import {
  type Database,
  type QueryRow,
  type Transaction,
  createDatabase,
  databaseSection,
} from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { systemActorId } from '@fixora/platform-events';
import {
  type MemorySink,
  createLogger,
  createMemorySink,
  createTelemetry,
} from '@fixora/platform-observability';
import { type MemoryExporter, createMemoryExporter } from '@fixora/platform-observability/testing';
import {
  DELIVERED_OUTBOX_RETENTION,
  RESOLVED_JOB_FAILURE_RETENTION,
} from '@fixora/platform-outbox';
import {
  type Scheduler,
  type TickReport,
  createScheduler,
  readJobRunState,
} from '@fixora/platform-scheduler';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import type { RetentionExpirySettings } from './config.js';
import { RETENTION_EXPIRE_ACTION, createRetentionExpiryJob } from './expiry-job.js';
import type { RetentionOperation } from './operation.js';
import {
  type ActiveRetentionClass,
  RETENTION_CLASSES,
  type RetentionRegistry,
} from './registry.js';
import type { RetentionBindings } from './validate.js';

/**
 * The retention expiry job against a real PostgreSQL (FIX-DATA-007 AC-09, AC-10, AC-11, AC-12, AC-14,
 * AC-16) on the dedicated test database named by `DATABASE_URL`, under the shared marker guard;
 * fails closed without it. The bundled migration set is applied through the runner. The job runs
 * through the unchanged scheduler over test-only classes on a probe table, whose operation is written
 * here exactly as an owner package would write one (decision D4), and, for AC-16, beside the two real
 * outbox classes. Rows are written at controlled ages relative to the database clock.
 */
function testDatabaseUrl(): string {
  const raw = process.env.DATABASE_URL;
  if (raw === undefined || raw === '') {
    throw new Error(
      'DATABASE_URL must name the dedicated integration-test database; the FIX-DATA-007 expiry job suite fails closed without it',
    );
  }
  const outcome = databaseSection.fields.DATABASE_URL.spec.parse(raw);
  if (!outcome.ok) throw new Error(`DATABASE_URL ${outcome.reason}`);
  return outcome.value;
}

const identity = {
  service_name: 'fixora-worker',
  service_version: 'test',
  environment: 'development',
} as const;
const ACTOR_ID = systemActorId('retention-expiry');
const PROBE_TABLE = 'platform.retention_probe_rows';

const probeClass = (id: string): ActiveRetentionClass =>
  Object.freeze({
    id,
    owner: 'test',
    table: PROBE_TABLE,
    classification: 'INTERNAL',
    description: 'A test-only class over the probe table.',
    status: 'active',
    window: Object.freeze({ days: 30 }),
    source: 'test decision',
    sourceText: 'test rows 30 days',
    operation: id.toUpperCase().replaceAll('-', '_'),
  });

interface ProbeOperation extends RetentionOperation {
  /** When true, the operation deletes its batch and then a statement fails, inside the batch transaction. */
  failing: boolean;
  /**
   * A hook awaited at the start of `expire`, while the run holds the job's lease: AC-11 holds the
   * first run here until the second instance has tried the lease, so the two runs overlap for sure.
   */
  beforeExpire?: (() => Promise<void>) | undefined;
}

/** The expiry operation of a probe class: the D4 statement shape over the probe table. */
function probeOperation(classId: string): ProbeOperation {
  const operation: ProbeOperation = {
    failing: false,
    async expire(tx: Transaction, input) {
      await operation.beforeExpire?.();
      if (input.actor.type !== 'system' || input.actor.id !== ACTOR_ID) {
        throw new TypeError('probe: actor must be retention-expiry');
      }
      const result = await tx.query(
        `DELETE FROM ${PROBE_TABLE} WHERE id IN (SELECT id FROM ${PROBE_TABLE} WHERE class = $1 AND created_at <= $2 ORDER BY created_at LIMIT $3 FOR UPDATE SKIP LOCKED)`,
        [classId, input.cutoff.toISOString(), input.batchSize],
      );
      if (operation.failing) await tx.query('SELECT 1 / 0');
      return { deleted: result.rowCount };
    },
    async oldestOverdue(tx: Transaction, input) {
      const row = (
        await tx.query<{ oldest: Date | null } & QueryRow>(
          `SELECT min(created_at) AS oldest FROM ${PROBE_TABLE} WHERE class = $1 AND created_at <= $2`,
          [classId, input.cutoff.toISOString()],
        )
      ).rows[0];
      const oldest = row?.oldest ?? null;
      if (oldest === null) return null;
      return new Date(oldest.getTime() + (input.asOf.getTime() - input.cutoff.getTime()));
    },
  };
  return operation;
}

const SETTINGS: RetentionExpirySettings = {
  intervalMs: 3_600_000,
  batchSize: 10,
  maxBatchesPerRun: 100,
  runBoundMs: 600_000,
};

interface Instance {
  readonly scheduler: Scheduler;
  readonly exporter: MemoryExporter;
  readonly sink: MemorySink;
  tick(): Promise<TickReport>;
}

describe('FIX-DATA-007 retention expiry job against a real PostgreSQL', () => {
  let database: Database | undefined;
  let other: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };
  const adm = (): DatabaseTestAdmin => {
    if (admin === undefined) throw new Error('admin not initialised');
    return admin;
  };
  const connect = () =>
    createDatabase({
      lockWaitMs: 'none',
      config: { DATABASE_URL: new SecretValue(testDatabaseUrl()) },
      logger: createLogger({ identity, sink: createMemorySink() }),
    });

  /** The job and the unchanged scheduler over `registry` and `bindings`, on `handle`. */
  const instance = (
    registry: RetentionRegistry,
    bindings: RetentionBindings,
    settings: Partial<RetentionExpirySettings> = {},
    handle: Database = db(),
  ): Instance => {
    const exporter = createMemoryExporter();
    const sink = createMemorySink();
    const logger = createLogger({ identity, sink, level: 'debug' });
    const telemetry = createTelemetry({ identity, exporter });
    const job = createRetentionExpiryJob({
      database: handle,
      logger,
      telemetry,
      settings: { ...SETTINGS, ...settings },
      registry,
      bindings,
    });
    const scheduler = createScheduler({ database: handle, logger, telemetry, jobs: [job] });
    return { scheduler, exporter, sink, tick: () => scheduler.tick('retention-expiry') };
  };

  /** Rows of a probe class, `count` of them `age` old (a SQL interval), each with a distinct label. */
  const rows = (classId: string, count: number, age: string, label = classId) =>
    adm().rows(
      `INSERT INTO ${PROBE_TABLE} (class, label, created_at) SELECT $1, $2 || '-row-' || g, now() - $3::interval - g * interval '1 second' FROM generate_series(1, $4::int) AS g`,
      [classId, label, age, count],
    );
  const remaining = async (classId: string) =>
    Number(
      (
        await adm().rows<{ n: string }>(
          `SELECT count(*) AS n FROM ${PROBE_TABLE} WHERE class = $1`,
          [classId],
        )
      )[0]?.n,
    );
  const runState = () => db().transaction((tx) => readJobRunState(tx, 'retention-expiry'));
  const auditsOf = async (correlationId: string) =>
    (await readAuditEvents(db(), { actorId: ACTOR_ID })).filter(
      (row) => row.correlation_id === correlationId,
    );
  interface StoredClass {
    data_class: string;
    outcome: string;
    batches: number;
    deleted: number;
    error_code?: string;
  }
  const summaryOf = (state: Awaited<ReturnType<typeof runState>>) => {
    const stored = state?.last_summary as {
      batches: number;
      deleted: number;
      classes: StoredClass[];
    };
    return {
      ...stored,
      order: stored.classes.map((entry) => entry.data_class),
      classes: Object.fromEntries(stored.classes.map((entry) => [entry.data_class, entry])),
    };
  };
  const metric = (exporter: MemoryExporter, name: string) =>
    exporter.records.filter((r) => r.kind === 'metric' && r.name === name);

  beforeAll(async () => {
    database = connect();
    other = connect();
    admin = createDatabaseTestAdmin(database, {
      applyBundledMigrations: true,
      probeTables: [
        {
          name: PROBE_TABLE,
          columns:
            'id bigserial PRIMARY KEY, class text NOT NULL, label text NOT NULL, created_at timestamptz NOT NULL',
        },
      ],
      tables: BUNDLED_MIGRATION_TABLES,
      functions: BUNDLED_MIGRATION_FUNCTIONS,
    });
    await admin.assertDedicated();
    await admin.tearDown();
    await admin.setUp();
  });

  beforeEach(async () => {
    await adm().rows(`DELETE FROM ${PROBE_TABLE}`);
    await adm().rows('DELETE FROM platform.scheduled_jobs');
    await adm().rows('DELETE FROM platform.job_failures');
    await adm().rows('DELETE FROM platform.outbox_events');
  });

  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
      await other?.close();
    }
  });

  test('AC-09: one audit row per committed non-empty batch, as retention-expiry, counts only; younger rows kept', async () => {
    await rows('probe-a', 25, '31 days', 'secret-label');
    await rows('probe-a', 3, '29 days', 'young-label');
    const a = instance([probeClass('probe-a')], { 'probe-a': probeOperation('probe-a') });
    await expect(a.tick()).resolves.toEqual({
      status: 'ran',
      outcome: 'succeeded',
      recorded: true,
    });
    expect(await remaining('probe-a')).toBe(3);
    const correlation = (await runState())?.last_correlation_id ?? '';
    const audits = await auditsOf(correlation);
    expect(audits).toHaveLength(3);
    for (const audit of audits) {
      expect(audit).toMatchObject({
        actor_type: 'system',
        actor_id: ACTOR_ID,
        action: RETENTION_EXPIRE_ACTION,
        resource_type: 'probe-a',
        resource_id: correlation,
        before_summary: null,
        reason: null,
      });
      expect(Object.keys(audit.after_summary as object).sort()).toEqual([
        'cutoff',
        'deleted',
        'source',
        'window',
      ]);
    }
    expect(audits.map((row) => (row.after_summary as { deleted: number }).deleted)).toEqual([
      10, 10, 5,
    ]);
    // no deleted row's label or id reaches an audit row or a log line
    const text = JSON.stringify([audits, a.sink.records]);
    expect(text).not.toContain('secret-label');
    expect(text).not.toContain('-row-');
  });

  test('AC-09: a failed batch leaves its rows and no audit row; a run over nothing writes no audit row', async () => {
    await rows('probe-failing', 5, '31 days');
    const failing = probeOperation('probe-failing');
    failing.failing = true;
    const a = instance([probeClass('probe-failing')], { 'probe-failing': failing });
    await expect(a.tick()).resolves.toMatchObject({ outcome: 'failed' });
    expect(await remaining('probe-failing')).toBe(5);
    expect(await auditsOf((await runState())?.last_correlation_id ?? '')).toEqual([]);

    await adm().rows(`DELETE FROM ${PROBE_TABLE}`);
    const empty = instance([probeClass('probe-a')], { 'probe-a': probeOperation('probe-a') });
    await expect(empty.tick()).resolves.toMatchObject({ outcome: 'succeeded' });
    expect(await auditsOf((await runState())?.last_correlation_id ?? '')).toEqual([]);
  });

  test('AC-10: a batch limit of 2 at batch size 10 deletes 20 of 25, reports the remaining age as overdue, and the next run deletes 5', async () => {
    await rows('probe-a', 25, '31 days');
    const a = instance(
      [probeClass('probe-a')],
      { 'probe-a': probeOperation('probe-a') },
      {
        maxBatchesPerRun: 2,
      },
    );
    await a.tick();
    expect(await remaining('probe-a')).toBe(5);
    expect(summaryOf(await runState()).classes['probe-a']).toMatchObject({
      outcome: 'completed',
      batches: 2,
      deleted: 20,
      limited: true,
    });
    const overdue = metric(a.exporter, 'retention.overdue.oldest_age');
    const age = overdue.at(-1);
    expect(age).toMatchObject({ labels: { data_class: 'probe-a' } });
    // the oldest leftover row became due about one day ago (31 days old, 30-day window)
    expect(age?.kind === 'metric' && age.value).toBeGreaterThan(86_000_000);
    await a.tick();
    expect(await remaining('probe-a')).toBe(0);
    expect(summaryOf(await runState()).deleted).toBe(5);
    expect(metric(a.exporter, 'retention.overdue.oldest_age').at(-1)).toMatchObject({ value: 0 });
  });

  test('AC-10: three backlogged classes under a limit of 4 run 1, 1 and 2 batches and never more', async () => {
    for (const id of ['probe-a', 'probe-b', 'probe-c']) await rows(id, 50, '31 days');
    const ids = ['probe-a', 'probe-b', 'probe-c'];
    const a = instance(
      ids.map(probeClass),
      Object.fromEntries(ids.map((id) => [id, probeOperation(id)])),
      { maxBatchesPerRun: 4 },
    );
    await a.tick();
    const summary = summaryOf(await runState());
    expect(ids.map((id) => summary.classes[id]?.batches)).toEqual([1, 1, 2]);
    expect(summary.batches).toBe(4);
    expect(await Promise.all(ids.map(remaining))).toEqual([40, 40, 30]);
  });

  test('AC-11: two instances ticking together run the job once; running again on the same rows deletes nothing more', async () => {
    await rows('probe-a', 15, '31 days');
    const registry = [probeClass('probe-a')];
    // the first run is held inside its lease (in its first batch) until the second instance has
    // tried to take the lease: the overlap is certain, not left to timing (the CI flake of
    // 2026-11-28: a quick first run released its lease before the second tried, and both ran)
    let entered: () => void = () => undefined;
    const inside = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const held = probeOperation('probe-a');
    held.beforeExpire = () => {
      held.beforeExpire = undefined; // one-shot: later batches and ticks go straight through
      entered();
      return gate;
    };
    const first = instance(registry, { 'probe-a': held });
    if (other === undefined) throw new Error('second handle not initialised');
    const second = instance(registry, { 'probe-a': probeOperation('probe-a') }, {}, other);
    const firstRun = first.tick();
    let secondReport;
    try {
      await Promise.race([
        inside,
        firstRun.then((report) => {
          throw new Error(
            `the first run ended before it held its lease: ${JSON.stringify(report)}`,
          );
        }),
      ]);
      secondReport = await second.tick();
    } finally {
      release();
    }
    const firstReport = await firstRun;
    expect([firstReport.status, secondReport.status]).toEqual(['ran', 'skipped']);
    expect(metric(first.exporter, 'scheduler.ticks.skipped')).toEqual([]);
    expect(metric(second.exporter, 'scheduler.ticks.skipped')).toEqual([
      expect.objectContaining({ value: 1, labels: { job: 'retention-expiry' } }),
    ]);
    expect(await remaining('probe-a')).toBe(0);
    await first.tick();
    const again = await runState();
    expect(summaryOf(again).deleted).toBe(0);
    expect(await auditsOf(again?.last_correlation_id ?? '')).toEqual([]);
  });

  test('AC-12: a failing class before a good one: partial, the good class deletes, a failure record opens; the next run resolves it', async () => {
    await rows('probe-bad', 5, '31 days');
    await rows('probe-good', 5, '31 days');
    const bad = probeOperation('probe-bad');
    bad.failing = true;
    const a = instance([probeClass('probe-bad'), probeClass('probe-good')], {
      'probe-bad': bad,
      'probe-good': probeOperation('probe-good'),
    });
    await expect(a.tick()).resolves.toMatchObject({ outcome: 'partial' });
    const first = summaryOf(await runState());
    const code = first.classes['probe-bad']?.error_code ?? '';
    expect(code).toMatch(/^DATABASE_[A-Z_]+$/);
    expect(await remaining('probe-bad')).toBe(5);
    expect(await remaining('probe-good')).toBe(0);
    const open = await adm().rows(
      "SELECT job_type, job_id, last_error_code, attempt_count, status, resolved_at, correlation_id FROM platform.job_failures WHERE job_type = 'retention-expiry'",
    );
    expect(open).toEqual([
      {
        job_type: 'retention-expiry',
        job_id: 'probe-bad',
        last_error_code: code,
        attempt_count: 1,
        status: 'open',
        resolved_at: null,
        correlation_id: (await runState())?.last_correlation_id,
      },
    ]);
    expect(metric(a.exporter, 'retention.class.failures')).toEqual([
      expect.objectContaining({ value: 1, labels: { data_class: 'probe-bad', error_code: code } }),
    ]);

    await a.tick(); // still failing: the same record, attempt 2
    expect(
      (
        await adm().rows<{ attempt_count: number }>(
          "SELECT attempt_count FROM platform.job_failures WHERE job_id = 'probe-bad'",
        )
      )[0]?.attempt_count,
    ).toBe(2);

    bad.failing = false;
    await expect(a.tick()).resolves.toMatchObject({ outcome: 'succeeded' });
    expect(await remaining('probe-bad')).toBe(0);
    const resolved = await adm().rows<{ status: string; resolved_at: Date | null }>(
      "SELECT status, resolved_at FROM platform.job_failures WHERE job_id = 'probe-bad'",
    );
    expect(resolved[0]?.status).toBe('resolved');
    expect(resolved[0]?.resolved_at).toBeInstanceOf(Date);
  });

  test('AC-14: the run-state row holds start, end, outcome, per-class counts and correlation; metrics carry declared labels only', async () => {
    await rows('probe-a', 12, '31 days', 'private-label');
    const a = instance([probeClass('probe-a')], { 'probe-a': probeOperation('probe-a') });
    await a.tick();
    const state = await runState();
    expect(state).toMatchObject({
      job_name: 'retention-expiry',
      lease_token: null,
      last_outcome: 'succeeded',
      last_summary: {
        batches: 2,
        deleted: 12,
        classes: [
          { data_class: 'probe-a', outcome: 'completed', batches: 2, deleted: 12, limited: false },
        ],
      },
    });
    expect(state?.last_started_at).toBeInstanceOf(Date);
    expect(state?.last_finished_at).toBeInstanceOf(Date);
    expect(state?.last_succeeded_at).toBeInstanceOf(Date);
    expect(state?.last_correlation_id).toMatch(/^[0-9a-f-]{36}$/);
    const declared: Record<string, readonly string[]> = {
      'retention.rows.expired': ['data_class'],
      'retention.class.failures': ['data_class', 'error_code'],
      'retention.overdue.oldest_age': ['data_class'],
      'scheduler.ticks.skipped': ['job'],
      'scheduler.run.duration': ['job', 'outcome'],
      'scheduler.last_success.age': ['job'],
    };
    const metrics = a.exporter.records.filter((r) => r.kind === 'metric');
    expect(new Set(metrics.map((r) => r.name))).toEqual(
      new Set([
        'retention.rows.expired',
        'retention.overdue.oldest_age',
        'scheduler.run.duration',
        'scheduler.last_success.age',
      ]),
    );
    for (const record of metrics) {
      expect(declared[record.name]).toEqual(expect.arrayContaining(Object.keys(record.labels)));
    }
    expect(
      metric(a.exporter, 'retention.rows.expired').map((r) => r.kind === 'metric' && r.value),
    ).toEqual([10, 2]);
    const finished = a.sink.records.find((r) => r.message === 'scheduled job finished');
    expect(finished).toMatchObject({
      level: 'info',
      job: 'retention-expiry',
      outcome: 'succeeded',
      correlation_id: state?.last_correlation_id,
    });
    expect(JSON.stringify(a.sink.records)).not.toContain('private-label');
  });

  test('AC-16: a test-only class added to a registry copy beside the real outbox classes is expired by the unchanged job and scheduler', async () => {
    await rows('probe-added', 4, '31 days');
    await rows('probe-added', 2, '1 day');
    await adm().rows(
      `INSERT INTO platform.outbox_events (id, event_type, event_version, aggregate_type, aggregate_id, payload_json, metadata_json, occurred_at, recorded_at, published_at, attempt_count, correlation_id, actor_type, actor_id)
       VALUES ($1, 'fixora.test.retention_probe', 1, 'Probe', $1, '{}'::jsonb, '{}'::jsonb, now() - interval '32 days', now() - interval '32 days', now() - interval '31 days', 0, $1, 'system', $1),
              ($2, 'fixora.test.retention_probe', 1, 'Probe', $2, '{}'::jsonb, '{}'::jsonb, now() - interval '2 days', now() - interval '2 days', now() - interval '1 day', 0, $2, 'system', $2)`,
      ['6a1d5e2c-0b3f-4c8a-9d7e-1f2a3b4c5d01', '6a1d5e2c-0b3f-4c8a-9d7e-1f2a3b4c5d02'],
    );
    const registry: RetentionRegistry = [
      ...RETENTION_CLASSES.filter(
        (entry) => entry.id === 'delivered-outbox-event' || entry.id === 'resolved-job-failure',
      ),
      ...RETENTION_CLASSES.filter((entry) => entry.status === 'deferred'),
      probeClass('probe-added'),
    ];
    const a = instance(registry, {
      'delivered-outbox-event': DELIVERED_OUTBOX_RETENTION,
      'resolved-job-failure': RESOLVED_JOB_FAILURE_RETENTION,
      'probe-added': probeOperation('probe-added'),
    });
    await expect(a.tick()).resolves.toEqual({
      status: 'ran',
      outcome: 'succeeded',
      recorded: true,
    });
    expect(await remaining('probe-added')).toBe(2);
    expect(
      await adm().rows<{ id: string }>('SELECT id FROM platform.outbox_events ORDER BY id'),
    ).toEqual([{ id: '6a1d5e2c-0b3f-4c8a-9d7e-1f2a3b4c5d02' }]);
    const summary = summaryOf(await runState());
    expect(summary.order).toEqual([
      'delivered-outbox-event',
      'resolved-job-failure',
      'probe-added',
    ]);
    expect(summary.classes['probe-added']).toMatchObject({ deleted: 4 });
    expect(summary.classes['delivered-outbox-event']).toMatchObject({ deleted: 1 });
    const audits = await auditsOf((await runState())?.last_correlation_id ?? '');
    expect(audits.map((row) => row.resource_type).sort()).toEqual([
      'delivered-outbox-event',
      'probe-added',
    ]);
  });
});
