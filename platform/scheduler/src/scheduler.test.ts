import { AppError, INTERNAL_UNEXPECTED } from '@fixora/platform-errors';
import {
  type LogRecord,
  createLogger,
  createMemorySink,
  createTelemetry,
  getContext,
} from '@fixora/platform-observability';
import { createMemoryExporter } from '@fixora/platform-observability/testing';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import type { JobRunContext, JobRunResult, ScheduledJob } from './job.js';
import { SCHEDULER_INSTRUMENTS } from './metrics.js';
import {
  ACQUIRE_LEASE_SQL,
  FINISH_RUN_SQL,
  INSERT_JOB_ROW_SQL,
  READ_LAST_SUCCESS_SQL,
} from './run-state.js';
import { createScheduler, runFailureCode } from './scheduler.js';
import { createFakeSchedulerDatabase } from './test-support/fake-database.js';

/**
 * FIX-DATA-007 D8 and AC-15 (scheduler half), with fake timers and an in-memory run-state table:
 * run at start, the next run an interval after the previous end, no overlap, skip and count, a fresh
 * correlation per run, the run bound, failure recording, a never-rejecting loop, and a stop that lets
 * the current run finish, records it and releases the lease.
 */

const identity = {
  service_name: 'fixora-worker',
  service_version: 'test',
  environment: 'development',
} as const;

function harness(jobs: readonly ScheduledJob[]) {
  const database = createFakeSchedulerDatabase();
  const sink = createMemorySink();
  const exporter = createMemoryExporter();
  const logger = createLogger({ identity, sink, level: 'debug' });
  const telemetry = createTelemetry({ identity, exporter });
  const scheduler = createScheduler({ database, logger, telemetry, jobs });
  const metrics = (name: string) =>
    exporter.records.filter((record) => record.kind === 'metric' && record.name === name);
  const logs = (message: string): LogRecord[] => sink.records.filter((r) => r.message === message);
  return { database, sink, exporter, scheduler, metrics, logs };
}

const succeeded = (summary: JobRunResult['summary'] = { done: 1 }): JobRunResult => ({
  outcome: 'succeeded',
  summary,
});

function job(
  run: (context: JobRunContext) => Promise<JobRunResult>,
  overrides: Partial<Omit<ScheduledJob, 'run'>> = {},
): ScheduledJob {
  return { name: 'probe-job', intervalMs: 10_000, runBoundMs: 2_000, run, ...overrides };
}

const wait = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-11-02T12:00:00.000Z') });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('createScheduler refuses what it cannot run', () => {
  const database = createFakeSchedulerDatabase();
  const logger = createLogger({ identity, sink: createMemorySink() });
  const telemetry = createTelemetry({ identity, exporter: createMemoryExporter() });
  const ok = job(() => Promise.resolve(succeeded()));
  test.each([
    ['a name that is not kebab-case', { ...ok, name: 'Probe_Job' }, /kebab-case/],
    ['an interval of zero', { ...ok, intervalMs: 0 }, /intervalMs/],
    ['an interval a timer cannot hold', { ...ok, intervalMs: 2 ** 31 }, /intervalMs/],
    ['a fractional run bound', { ...ok, runBoundMs: 1.5 }, /runBoundMs/],
    ['no run function', { ...ok, run: undefined }, /run\(context\)/],
  ])('%s', (_name, candidate, message) => {
    expect(() =>
      createScheduler({
        database,
        logger,
        telemetry,
        jobs: [candidate as unknown as ScheduledJob],
      }),
    ).toThrow(message);
  });

  test('two jobs of one name', () => {
    expect(() => createScheduler({ database, logger, telemetry, jobs: [ok, ok] })).toThrow(
      /registered twice/,
    );
  });

  test('a missing database, logger or telemetry', () => {
    expect(() => createScheduler({ database: {} as never, logger, telemetry, jobs: [] })).toThrow(
      /database/,
    );
    expect(() => createScheduler({ database, logger: {} as never, telemetry, jobs: [] })).toThrow(
      /logger/,
    );
    expect(() => createScheduler({ database, logger, telemetry: {} as never, jobs: [] })).toThrow(
      /telemetry/,
    );
  });
});

describe('the scheduler loop', () => {
  test('runs at start, then intervalMs after the previous run ended, never overlapping', async () => {
    const starts: number[] = [];
    let active = 0;
    let overlapped = false;
    const { scheduler } = harness([
      job(async () => {
        starts.push(Date.now());
        active += 1;
        if (active > 1) overlapped = true;
        await wait(3_000);
        active -= 1;
        return succeeded();
      }),
    ]);
    const controller = new AbortController();
    const t0 = Date.now();
    const running = scheduler.run(controller.signal);
    await vi.advanceTimersByTimeAsync(0);
    expect(starts).toEqual([t0]); // at start
    await vi.advanceTimersByTimeAsync(12_999);
    expect(starts).toHaveLength(1); // not at 10 s: the interval counts from the end (3 s)
    await vi.advanceTimersByTimeAsync(1);
    expect(starts).toEqual([t0, t0 + 13_000]);
    await vi.advanceTimersByTimeAsync(13_000);
    expect(starts).toEqual([t0, t0 + 13_000, t0 + 26_000]);
    expect(overlapped).toBe(false);
    controller.abort();
    await vi.advanceTimersByTimeAsync(3_000);
    await expect(running).resolves.toBeUndefined();
  });

  test('a run longer than the interval delays the next one instead of overlapping it', async () => {
    const starts: number[] = [];
    const { scheduler } = harness([
      job(
        async () => {
          starts.push(Date.now());
          await wait(25_000);
          return succeeded();
        },
        { runBoundMs: 30_000 },
      ),
    ]);
    const controller = new AbortController();
    const t0 = Date.now();
    const running = scheduler.run(controller.signal);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(starts).toEqual([t0, t0 + 35_000]);
    controller.abort();
    await vi.advanceTimersByTimeAsync(25_000);
    await running;
  });

  test('records the run: start, end, outcome, summary and the correlation it ran under; the lease is twice the run bound and released by its token', async () => {
    const seen: { correlation: string | undefined; contextId: string; job: unknown }[] = [];
    let leaseDuringRun: number | null = null;
    const h = harness([
      job(async (context) => {
        seen.push({
          correlation: getContext()?.correlation_id,
          contextId: context.correlationId,
          job: getContext()?.job,
        });
        leaseDuringRun = h.database.rows.get('probe-job')?.lease_expires_at ?? null;
        await wait(500);
        return succeeded({ classes: 2 });
      }),
    ]);
    const t0 = Date.now();
    const report = await (async () => {
      const pending = h.scheduler.tick('probe-job');
      await vi.advanceTimersByTimeAsync(500);
      return pending;
    })();
    expect(report).toEqual({ status: 'ran', outcome: 'succeeded', recorded: true });
    expect(leaseDuringRun).toBe(t0 + 4_000);
    const row = h.database.rows.get('probe-job');
    expect(row).toMatchObject({
      lease_token: null,
      lease_expires_at: null,
      last_started_at: t0,
      last_finished_at: t0 + 500,
      last_succeeded_at: t0 + 500,
      last_outcome: 'succeeded',
      last_summary: { classes: 2 },
    });
    expect(seen[0]?.correlation).toBe(seen[0]?.contextId);
    expect(seen[0]?.job).toBe('probe-job');
    expect(row?.last_correlation_id).toBe(seen[0]?.contextId);
    expect(h.database.statements).toEqual([
      INSERT_JOB_ROW_SQL,
      ACQUIRE_LEASE_SQL,
      READ_LAST_SUCCESS_SQL,
      FINISH_RUN_SQL,
    ]);
    expect(h.logs('scheduled job finished')[0]).toMatchObject({
      level: 'info',
      job: 'probe-job',
      outcome: 'succeeded',
      duration_ms: 500,
      correlation_id: seen[0]?.contextId,
      summary: { classes: 2 },
    });
  });

  test('every run gets a fresh correlation', async () => {
    const ids: string[] = [];
    const { scheduler } = harness([
      job((context) => {
        ids.push(context.correlationId);
        return Promise.resolve(succeeded());
      }),
    ]);
    await scheduler.tick('probe-job');
    await scheduler.tick('probe-job');
    expect(new Set(ids).size).toBe(2);
  });

  test('a tick while another instance holds an unexpired lease is skipped, counted and logged at debug; once the lease expires the job runs', async () => {
    const run = vi.fn(() => Promise.resolve(succeeded()));
    const h = harness([job(run)]);
    const t0 = Date.now();
    h.database.rows.set('probe-job', {
      job_name: 'probe-job',
      lease_token: '6f0c0ad1-07b8-4d57-9a43-2a5e2b7c2f00',
      lease_expires_at: t0 + 1_000,
      last_started_at: t0,
      last_finished_at: null,
      last_succeeded_at: t0 - 60_000,
      last_outcome: 'running',
      last_summary: null,
      last_correlation_id: null,
    });
    await expect(h.scheduler.tick('probe-job')).resolves.toEqual({ status: 'skipped' });
    expect(run).not.toHaveBeenCalled();
    expect(h.metrics('scheduler.ticks.skipped')).toEqual([
      expect.objectContaining({ value: 1, labels: { job: 'probe-job' } }),
    ]);
    // the skipped tick still reports the age of the last success, read from the row
    expect(h.metrics('scheduler.last_success.age')).toEqual([
      expect.objectContaining({ value: 60_000, labels: { job: 'probe-job' } }),
    ]);
    expect(h.logs('scheduled job skipped: another instance holds its lease')[0]?.level).toBe(
      'debug',
    );
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(h.scheduler.tick('probe-job')).resolves.toMatchObject({ status: 'ran' });
    expect(run).toHaveBeenCalledTimes(1);
  });

  test('a job that rejects is recorded failed with its stable code, never its message, and the loop continues', async () => {
    let calls = 0;
    const h = harness([
      job(() => {
        calls += 1;
        return Promise.reject(
          calls === 1 ? new Error('secret detail 42') : new AppError(INTERNAL_UNEXPECTED),
        );
      }),
    ]);
    const controller = new AbortController();
    const running = h.scheduler.run(controller.signal);
    await vi.advanceTimersByTimeAsync(0);
    expect(h.database.rows.get('probe-job')).toMatchObject({
      last_outcome: 'failed',
      last_summary: { error_code: 'UNKNOWN' },
      last_succeeded_at: null,
    });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(calls).toBe(2);
    expect(h.database.rows.get('probe-job')?.last_summary).toEqual({
      error_code: INTERNAL_UNEXPECTED.code,
    });
    expect(JSON.stringify(h.sink.records)).not.toContain('secret detail 42');
    expect(h.metrics('scheduler.run.duration').map((r) => r.kind === 'metric' && r.labels)).toEqual(
      [
        { job: 'probe-job', outcome: 'failed' },
        { job: 'probe-job', outcome: 'failed' },
      ],
    );
    controller.abort();
    await expect(running).resolves.toBeUndefined();
  });

  test('a result that is not { outcome, summary } is recorded failed', async () => {
    const h = harness([
      job(() => Promise.resolve({ outcome: 'done', summary: {} } as unknown as JobRunResult)),
    ]);
    await expect(h.scheduler.tick('probe-job')).resolves.toEqual({
      status: 'ran',
      outcome: 'failed',
      recorded: true,
    });
  });

  test('last_succeeded_at moves only on succeeded', async () => {
    const outcomes: JobRunResult['outcome'][] = ['succeeded', 'partial', 'interrupted', 'failed'];
    const h = harness([
      job(() => Promise.resolve({ outcome: outcomes.shift() ?? 'succeeded', summary: {} })),
    ]);
    const t0 = Date.now();
    await h.scheduler.tick('probe-job');
    for (let i = 0; i < 3; i += 1) {
      await vi.advanceTimersByTimeAsync(1_000);
      await h.scheduler.tick('probe-job');
      expect(h.database.rows.get('probe-job')?.last_succeeded_at).toBe(t0);
    }
    expect(h.database.rows.get('probe-job')?.last_outcome).toBe('failed');
  });

  test('a database outage while taking the lease skips the tick without running the job; the loop recovers', async () => {
    const run = vi.fn(() => Promise.resolve(succeeded()));
    const h = harness([job(run)]);
    h.database.failTransactions(1);
    const controller = new AbortController();
    const running = h.scheduler.run(controller.signal);
    await vi.advanceTimersByTimeAsync(0);
    expect(run).not.toHaveBeenCalled();
    expect(h.logs('scheduled job could not take its lease; this tick is skipped')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(run).toHaveBeenCalledTimes(1);
    controller.abort();
    await running;
  });

  test('a run whose state cannot be written is reported unrecorded and the lease is left to expire', async () => {
    const h = harness([
      job(() => {
        h.database.failTransactions(1);
        return Promise.resolve(succeeded());
      }),
    ]);
    await expect(h.scheduler.tick('probe-job')).resolves.toEqual({
      status: 'ran',
      outcome: 'succeeded',
      recorded: false,
    });
    expect(h.database.rows.get('probe-job')?.last_outcome).toBe('running');
    expect(
      h.logs('scheduled job could not record its run; its lease frees itself when it expires'),
    ).toHaveLength(1);
  });

  test('a run that lost its lease is not recorded over the run that took it', async () => {
    const h = harness([
      job(() => {
        const row = h.database.rows.get('probe-job');
        if (row !== undefined) row.lease_token = '0b7f3c8e-3f4a-4d61-8a2e-5d4c3b2a1f00';
        return Promise.resolve(succeeded());
      }),
    ]);
    await expect(h.scheduler.tick('probe-job')).resolves.toMatchObject({ recorded: false });
    expect(
      h.logs('scheduled job lost its lease before it finished; its run was not recorded'),
    ).toHaveLength(1);
  });

  test('boundReached turns true once the run has used its bound', async () => {
    const readings: boolean[] = [];
    const h = harness([
      job(async (context) => {
        readings.push(context.boundReached());
        await wait(1_999);
        readings.push(context.boundReached());
        await wait(1);
        readings.push(context.boundReached());
        return succeeded();
      }),
    ]);
    const pending = h.scheduler.tick('probe-job');
    await vi.advanceTimersByTimeAsync(2_000);
    await pending;
    expect(readings).toEqual([false, false, true]);
  });

  test('a stop during a run lets it finish its unit of work, records interrupted and releases the lease; run resolves only then', async () => {
    let units = 0;
    const h = harness([
      job(async (context) => {
        while (!context.signal.aborted) {
          await wait(1_000); // one unit of work, never cut short
          units += 1;
        }
        return { outcome: 'interrupted', summary: { units } };
      }),
    ]);
    const controller = new AbortController();
    let resolved = false;
    const running = h.scheduler.run(controller.signal).then(() => {
      resolved = true;
    });
    await vi.advanceTimersByTimeAsync(2_500);
    controller.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(resolved).toBe(false); // the third unit is still running
    expect(h.database.rows.get('probe-job')?.lease_token).not.toBeNull();
    await vi.advanceTimersByTimeAsync(500);
    await running;
    expect(units).toBe(3);
    expect(h.database.rows.get('probe-job')).toMatchObject({
      lease_token: null,
      lease_expires_at: null,
      last_outcome: 'interrupted',
      last_summary: { units: 3 },
    });
  });

  test('an aborted signal before the start runs nothing', async () => {
    const run = vi.fn(() => Promise.resolve(succeeded()));
    const { scheduler } = harness([job(run)]);
    const controller = new AbortController();
    controller.abort();
    await scheduler.run(controller.signal);
    expect(run).not.toHaveBeenCalled();
  });

  test('two jobs run side by side, each on its own interval', async () => {
    const calls: string[] = [];
    const { scheduler } = harness([
      job(() => (calls.push('a'), Promise.resolve(succeeded())), {
        name: 'job-a',
        intervalMs: 1_000,
      }),
      job(() => (calls.push('b'), Promise.resolve(succeeded())), {
        name: 'job-b',
        intervalMs: 3_000,
      }),
    ]);
    const controller = new AbortController();
    const running = scheduler.run(controller.signal);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(calls.filter((c) => c === 'a')).toHaveLength(4);
    expect(calls.filter((c) => c === 'b')).toHaveLength(2);
    controller.abort();
    await running;
  });

  test('tick names an unknown job with a TypeError', async () => {
    const { scheduler } = harness([]);
    await expect(scheduler.tick('nope')).rejects.toThrow(TypeError);
  });
});

describe('scheduler metrics (D11)', () => {
  test('each instrument is declared with its closed label set and refuses any other label', () => {
    expect(
      SCHEDULER_INSTRUMENTS.map(({ kind, name, unit, labels }) => ({ kind, name, unit, labels })),
    ).toEqual([
      { kind: 'counter', name: 'scheduler.ticks.skipped', unit: '1', labels: ['job'] },
      { kind: 'histogram', name: 'scheduler.run.duration', unit: 'ms', labels: ['job', 'outcome'] },
      { kind: 'gauge', name: 'scheduler.last_success.age', unit: 'ms', labels: ['job'] },
    ]);
    const telemetry = createTelemetry({ identity, exporter: createMemoryExporter() });
    const [skipped] = SCHEDULER_INSTRUMENTS;
    if (skipped === undefined) throw new Error('no instrument');
    expect(() => {
      telemetry.counter(skipped).add(1, { job_id: 'x' });
    }).toThrow(/not declared/);
  });

  test('runFailureCode keeps a taxonomy code and maps anything else to UNKNOWN', () => {
    expect(runFailureCode(new AppError(INTERNAL_UNEXPECTED))).toBe(INTERNAL_UNEXPECTED.code);
    expect(runFailureCode(new Error('x'))).toBe('UNKNOWN');
    expect(runFailureCode('x')).toBe('UNKNOWN');
  });
});
