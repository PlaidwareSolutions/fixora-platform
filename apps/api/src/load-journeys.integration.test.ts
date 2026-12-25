import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { ALLOW_CHECK } from './test-support/diagnosis-actors.js';
import { TEST_SYSTEM_ACTOR_ID, testDatabaseUrl } from './test-support/identity-api.js';
import {
  APPROVED_PRICE,
  FIRST_PRICE,
  JOURNEYS,
  REFUND,
  aiAnalysis,
  homeJob,
  isRefunded,
  statusStream,
} from './test-support/load/journeys.js';
import { loadVolume } from './test-support/load/local-only.js';
import {
  type RunOutcome,
  VOLUME_LABEL,
  createLoadRecorder,
  runIterations,
} from './test-support/load/measure.js';
import { moneyProblems, readJobMoney, readReports } from './test-support/load/payments.js';
import { type LoadWorld, type OutboxSamples, startLoadWorld } from './test-support/load/world.js';

/**
 * FIX-PROD-003 Part 1 (plan `docs/implementation/FIX-PROD-003-plan.md`): the pilot journeys as load
 * scenarios over provider doubles. CI runs them at a tiny volume, only to show that every scenario
 * still works; the same file with `LOAD_ITERATIONS`, `LOAD_CONCURRENCY` and `LOAD_RECORD` is the
 * local load run (`pnpm --filter @fixora/api load`).
 *
 * It asserts that each step was answered, that nothing failed and that the worker finished. It never
 * asserts a time: no threshold exists (OD-W11-17) and the volume is not the pilot's (OD-W11-10).
 *
 * Needs `pnpm build` (the worker runs from `apps/worker/dist/main.js`), `DATABASE_URL` for a
 * dedicated local test database and a local `REDIS_URL`.
 */
const volume = loadVolume(process.env);
const recorder = createLoadRecorder();

describe('FIX-PROD-003 part 1: the pilot journeys as load scenarios', () => {
  let world: LoadWorld | undefined;
  const w = (): LoadWorld => {
    if (world === undefined) throw new Error('the load world did not start');
    return world;
  };
  const outcomes: Record<string, RunOutcome> = {};
  let outbox: OutboxSamples | undefined;
  let money: Record<string, unknown> = {};
  let startedAt = new Date();

  beforeAll(async () => {
    const redisUrl = process.env.REDIS_URL;
    if (redisUrl === undefined || redisUrl === '')
      throw new Error('REDIS_URL must be set; this suite fails closed without it');
    world = await startLoadWorld({ databaseUrl: testDatabaseUrl(), redisUrl }, recorder);
    startedAt = new Date(); // the fixtures are not part of the run
  }, 180_000);

  afterAll(async () => {
    await world?.close();
  }, 60_000);

  const everyRunCompleted = (name: string, outcome: RunOutcome): void => {
    outcomes[name] = outcome;
    expect(outcome).toEqual({ completed: volume.iterations, failures: [] });
  };

  test('a home goes through diagnose, book and match, execution, scope change and the twin update', async () => {
    // no active safety policy, as on `main`: each case is held for a person
    w().api.diagnosis.safety.scriptNoActivePolicy();
    const watching = w().watchOutbox();
    let outcome: RunOutcome;
    try {
      outcome = await runIterations(volume, (n) => homeJob(w(), n));
    } finally {
      outbox = await watching.stop();
    }
    everyRunCompleted('one home job', outcome);
    expect(outbox.samples).toBeGreaterThan(0);
  }, 600_000);

  test('no money rule was broken: one hold, one charge and at most one payout per job, every provider report applied once', async () => {
    const { payments, api } = w();
    // every payout is with the provider; its reports came twice each, some before the call answered
    await payments.reportsTakenIn();
    // then all of them once more, at the same time
    const made = await payments.sendAllAgain();
    await payments.applyHeldReports();
    await payments.stopJob();
    const jobs = await readJobMoney(api.database);
    const reports = await readReports(api.database, made);
    const refundedJobs = Array.from({ length: volume.iterations }, (_, n) => n).filter(isRefunded);
    money = { payments: jobs.length, reports, deliveries_sent_again: payments.repeated() };
    expect(
      moneyProblems(
        {
          currency: 'USD',
          jobs: volume.iterations,
          firstPrice: BigInt(FIRST_PRICE),
          approvedPrice: BigInt(APPROVED_PRICE),
          platformFee: BigInt(APPROVED_PRICE) / 10n,
          refund: BigInt(REFUND),
          refundedJobs: refundedJobs.length,
        },
        jobs,
        payments.book.entries(),
        reports,
      ),
      JSON.stringify({ jobs, reports }, (_key, value: unknown) =>
        typeof value === 'bigint' ? String(value) : value,
      ),
    ).toEqual([]);
  }, 120_000);

  test('a case is analysed over the AI double', async () => {
    w().api.diagnosis.safety.script(ALLOW_CHECK);
    everyRunCompleted(JOURNEYS.aiAnalysis, await runIterations(volume, () => aiAnalysis(w())));
  }, 300_000);

  test('a change reaches an open status stream', async () => {
    everyRunCompleted(
      JOURNEYS.stream,
      await runIterations(volume, () => statusStream(w(), recorder)),
    );
  }, 300_000);

  test('the worker finishes every event, parks nothing, and the record names every journey', async () => {
    await w().until('outbox and worker', 'an empty outbox and idle queues', async () =>
      (await w().workerIsIdle()) ? true : undefined,
    );
    const [delivery] = await w().sql<{
      events: number;
      parked: number;
      p50_ms: number;
      p95_ms: number;
      per_second: number;
    }>(
      `SELECT count(*)::int AS events, (count(*) FILTER (WHERE parked_at IS NOT NULL))::int AS parked,
              round(extract(epoch FROM percentile_disc(0.5) WITHIN GROUP (ORDER BY published_at - recorded_at)) * 1000)::int AS p50_ms,
              round(extract(epoch FROM percentile_disc(0.95) WITHIN GROUP (ORDER BY published_at - recorded_at)) * 1000)::int AS p95_ms,
              round(count(*) / greatest(extract(epoch FROM max(published_at) - min(recorded_at)), 0.001), 1)::float AS per_second
         FROM platform.outbox_events WHERE recorded_at >= $1`,
      [startedAt.toISOString()],
    );
    // the harness verifies its fixture people as a stand-in system actor that no registry names, and
    // the worker refuses those events, as it must. Exactly those are left out: recorded before the
    // run and refused by the event contract. Any other open failure is the run's own
    const [jobs] = await w().sql<{ open: number }>(
      `SELECT count(*)::int AS open FROM platform.job_failures f
        WHERE f.status = 'open' AND NOT (f.job_type = 'event-router'
          AND f.last_error_code = 'EVENT_CONTRACT_VIOLATION' AND EXISTS (
          SELECT 1 FROM platform.outbox_events o
           WHERE o.id::text = f.job_id AND o.actor_id = $1 AND o.recorded_at < $2))`,
      [TEST_SYSTEM_ACTOR_ID, startedAt.toISOString()],
    );
    expect(delivery?.events).toBeGreaterThan(0);
    expect([delivery?.parked, jobs?.open]).toEqual([0, 0]);

    const journeys = recorder.summary();
    const record = {
      label: VOLUME_LABEL,
      thresholds: 'none (OD-W11-17)',
      meaning: 'shows that the scenarios work; no time in it is a performance or capacity result',
      environment: 'local; API and load generator in one process; provider doubles',
      commit: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
      started_at: startedAt.toISOString(),
      duration_ms: Date.now() - startedAt.getTime(),
      hosting_cost: 'none (local run)',
      volume,
      outcomes,
      journeys,
      money,
      outbox: { ...outbox, delivery, open_job_failures: jobs?.open },
      not_measured: ['slow statements', 'lock waits', 'browser timings'],
    };
    expect(Object.keys(journeys).sort()).toEqual(
      [...Object.values(JOURNEYS), 'outbox and worker']
        // a run of one job has no refunded one
        .filter((name) => name !== JOURNEYS.refund || volume.iterations > 1)
        .sort(),
    );
    for (const operations of Object.values(journeys))
      for (const operation of Object.values(operations)) expect(operation.errors).toBe(0);
    const path = process.env.LOAD_RECORD;
    if (path !== undefined && path !== '')
      writeFileSync(path, `${JSON.stringify(record, null, 2)}\n`);
  }, 120_000);
});
