import { SecretValue } from '@fixora/platform-config';
import { type Database, createDatabase, databaseSection } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import {
  type Logger,
  createLogger,
  createMemorySink,
  createTelemetry,
} from '@fixora/platform-observability';
import { type MemoryExporter, createMemoryExporter } from '@fixora/platform-observability/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import type { JobRunContext, JobRunResult, ScheduledJob } from './job.js';
import { acquireJobLease, finishJobRun, readJobRunState } from './run-state.js';
import { type Scheduler, createScheduler } from './scheduler.js';

/**
 * Real PostgreSQL proof of the scheduler's lease and run record (FIX-DATA-007 AC-11, AC-14) on the
 * dedicated test database named by `DATABASE_URL`, under the shared marker guard; fails closed
 * without it. The bundled migration set is applied through the runner, so `platform.scheduled_jobs`
 * is exactly what migration 0011 creates. Two database handles stand for two worker instances.
 */
function testDatabaseUrl(): string {
  const raw = process.env.DATABASE_URL;
  if (raw === undefined || raw === '') {
    throw new Error(
      'DATABASE_URL must name the dedicated integration-test database; the FIX-DATA-007 scheduler suite fails closed without it',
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
const logger = (): Logger => createLogger({ identity, sink: createMemorySink() });
const connect = (): Database =>
  createDatabase({
    lockWaitMs: 'none',
    config: { DATABASE_URL: new SecretValue(testDatabaseUrl()) },
    logger: logger(),
  });

interface Gate {
  readonly entered: Promise<void>;
  open(): void;
}

function gate(): Gate & { enter(): void; passed: Promise<void> } {
  let enter = (): void => undefined;
  let open = (): void => undefined;
  const entered = new Promise<void>((resolve) => {
    enter = resolve;
  });
  const passed = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { entered, passed, enter, open };
}

describe('FIX-DATA-007 scheduler against a real PostgreSQL', () => {
  let first: Database | undefined;
  let second: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const one = (): Database => {
    if (first === undefined) throw new Error('database not initialised');
    return first;
  };
  const two = (): Database => {
    if (second === undefined) throw new Error('database not initialised');
    return second;
  };
  const adm = (): DatabaseTestAdmin => {
    if (admin === undefined) throw new Error('admin not initialised');
    return admin;
  };
  const instance = (
    database: Database,
    run: (context: JobRunContext) => Promise<JobRunResult>,
  ): { scheduler: Scheduler; exporter: MemoryExporter } => {
    const exporter = createMemoryExporter();
    const job: ScheduledJob = { name: 'probe-job', intervalMs: 60_000, runBoundMs: 5_000, run };
    const scheduler = createScheduler({
      database,
      logger: logger(),
      telemetry: createTelemetry({ identity, exporter }),
      jobs: [job],
    });
    return { scheduler, exporter };
  };
  const state = () => one().transaction((tx) => readJobRunState(tx, 'probe-job'));

  beforeAll(async () => {
    first = connect();
    second = connect();
    admin = createDatabaseTestAdmin(first, {
      applyBundledMigrations: true,
      tables: BUNDLED_MIGRATION_TABLES,
      functions: BUNDLED_MIGRATION_FUNCTIONS,
    });
    await admin.assertDedicated();
    await admin.tearDown();
    await admin.setUp();
  });

  beforeEach(async () => {
    await adm().rows('DELETE FROM platform.scheduled_jobs');
  });

  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await first?.close();
      await second?.close();
    }
  });

  test('AC-11: while one instance runs the job, the other skips and counts the skip; after the release the other runs it', async () => {
    const held = gate();
    let firstRuns = 0;
    const a = instance(one(), async () => {
      firstRuns += 1;
      held.enter();
      await held.passed;
      return { outcome: 'succeeded', summary: { by: 'first' } };
    });
    let secondRuns = 0;
    const b = instance(two(), () => {
      secondRuns += 1;
      return Promise.resolve({ outcome: 'succeeded', summary: { by: 'second' } });
    });

    const running = a.scheduler.tick('probe-job');
    await held.entered;
    expect((await state())?.last_outcome).toBe('running');
    await expect(b.scheduler.tick('probe-job')).resolves.toEqual({ status: 'skipped' });
    expect(secondRuns).toBe(0);
    expect(
      b.exporter.records.filter((r) => r.kind === 'metric' && r.name === 'scheduler.ticks.skipped'),
    ).toEqual([expect.objectContaining({ value: 1, labels: { job: 'probe-job' } })]);

    held.open();
    await expect(running).resolves.toEqual({ status: 'ran', outcome: 'succeeded', recorded: true });
    await expect(b.scheduler.tick('probe-job')).resolves.toEqual({
      status: 'ran',
      outcome: 'succeeded',
      recorded: true,
    });
    expect([firstRuns, secondRuns]).toEqual([1, 1]);
    expect((await state())?.last_summary).toEqual({ by: 'second' });
  });

  test('AC-11: two instances ticking at the same moment run the job exactly once', async () => {
    let runs = 0;
    const job = async (): Promise<JobRunResult> => {
      runs += 1;
      await new Promise((resolve) => setTimeout(resolve, 200));
      return { outcome: 'succeeded', summary: {} };
    };
    const reports = await Promise.all([
      instance(one(), job).scheduler.tick('probe-job'),
      instance(two(), job).scheduler.tick('probe-job'),
    ]);
    expect(runs).toBe(1);
    expect(reports.map((r) => r.status).sort()).toEqual(['ran', 'skipped']);
  });

  test('AC-14: the run-state row holds start, end, outcome, summary and correlation; the lease is twice the run bound while running and cleared after', async () => {
    let correlation = '';
    let leaseMs = 0;
    const a = instance(one(), async (context) => {
      correlation = context.correlationId;
      const row = await state();
      leaseMs = (row?.lease_expires_at?.getTime() ?? 0) - (row?.last_started_at?.getTime() ?? 0);
      return { outcome: 'partial', summary: { classes: { probe: { deleted: 3 } } } };
    });
    await a.scheduler.tick('probe-job');
    expect(leaseMs).toBe(10_000);
    const row = await state();
    expect(row).toMatchObject({
      job_name: 'probe-job',
      lease_token: null,
      lease_expires_at: null,
      last_outcome: 'partial',
      last_summary: { classes: { probe: { deleted: 3 } } },
      last_correlation_id: correlation,
      last_succeeded_at: null,
    });
    expect(row?.last_started_at).toBeInstanceOf(Date);
    expect(row?.last_finished_at?.getTime()).toBeGreaterThanOrEqual(
      row?.last_started_at?.getTime() ?? Infinity,
    );
    const durations = a.exporter.records.filter(
      (r) => r.kind === 'metric' && r.name === 'scheduler.run.duration',
    );
    expect(durations).toEqual([
      expect.objectContaining({
        labels: { job: 'probe-job', outcome: 'partial' },
        correlation_id: correlation,
      }),
    ]);
  });

  test('AC-14: last_succeeded_at moves only on a succeeded run, and the age gauge reads it on the next tick', async () => {
    const outcomes: JobRunResult['outcome'][] = ['succeeded', 'failed'];
    const a = instance(one(), () =>
      Promise.resolve({ outcome: outcomes.shift() ?? 'succeeded', summary: {} }),
    );
    await a.scheduler.tick('probe-job');
    const success = (await state())?.last_succeeded_at;
    expect(success).toBeInstanceOf(Date);
    await a.scheduler.tick('probe-job');
    const row = await state();
    expect(row?.last_outcome).toBe('failed');
    expect(row?.last_succeeded_at?.getTime()).toBe(success?.getTime());
    const ages = a.exporter.records.filter(
      (r) => r.kind === 'metric' && r.name === 'scheduler.last_success.age',
    );
    expect(ages.length).toBeGreaterThanOrEqual(2);
    for (const age of ages) {
      expect(age).toMatchObject({ labels: { job: 'probe-job' } });
      expect(age.kind === 'metric' && age.value).toBeGreaterThanOrEqual(0);
    }
  });

  test('a lease that expired (a crashed run) is taken over, and the crashed run cannot finish over the new one', async () => {
    const crashed = '1d8f0c3e-6a1b-4c2d-9e3f-4a5b6c7d8e90';
    await one().transaction((tx) =>
      acquireJobLease(tx, { job: 'probe-job', token: crashed, leaseMs: 1, correlationId: crashed }),
    );
    await adm().rows(
      "UPDATE platform.scheduled_jobs SET lease_expires_at = now() - interval '1 second' WHERE job_name = 'probe-job'",
    );
    let newToken = '';
    const a = instance(one(), async () => {
      newToken = (await state())?.lease_token ?? '';
      const late = await two().transaction((tx) =>
        finishJobRun(tx, { job: 'probe-job', token: crashed, outcome: 'succeeded', summary: {} }),
      );
      expect(late).toEqual({ recorded: false });
      return { outcome: 'succeeded', summary: { after: 'crash' } };
    });
    await expect(a.scheduler.tick('probe-job')).resolves.toMatchObject({ status: 'ran' });
    expect(newToken).not.toBe(crashed);
    expect((await state())?.last_summary).toEqual({ after: 'crash' });
  });

  test('the table refuses a job name outside kebab-case and a token without its expiry', async () => {
    await expect(
      adm().rows("INSERT INTO platform.scheduled_jobs (job_name) VALUES ('Bad_Name')"),
    ).rejects.toThrow();
    await expect(
      adm().rows(
        "INSERT INTO platform.scheduled_jobs (job_name, lease_token) VALUES ('probe-job', gen_random_uuid())",
      ),
    ).rejects.toThrow();
    await expect(
      adm().rows(
        "INSERT INTO platform.scheduled_jobs (job_name, last_outcome) VALUES ('probe-job', 'unknown')",
      ),
    ).rejects.toThrow();
  });
});
