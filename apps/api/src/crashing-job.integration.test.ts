import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

import {
  createDiagnosisApplication,
  createStaticMediaConsent,
  createStaticSafetyPolicy,
} from '@fixora/domain-diagnosis-ai/application';
import type { Transaction } from '@fixora/platform-database';
import { findRepositoryRoot, loadEventContracts } from '@fixora/platform-events';
import {
  NOOP_TELEMETRY,
  createLogger,
  createMemorySink,
  runWithContext,
} from '@fixora/platform-observability';
import { createOutbox, readEventRedelivery, requestEventRedelivery } from '@fixora/platform-outbox';
import { SecretValue } from '@fixora/platform-config';
import { type QueueConnection, createQueueConnection, queuePrefix } from '@fixora/platform-queues';
import { type TestHostedProcess, createTestHostedProcess } from '@fixora/platform-queues/testing';
import { createMemoryObjectStore } from '@fixora/platform-storage/testing';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';

import { TEST_MEDIA_LIMITS } from './test-support/diagnosis-api.js';
import {
  type IdentityApi,
  startIdentityApi,
  testDatabaseUrl,
} from './test-support/identity-api.js';
import { workerSource } from './test-support/worker-process.js';

/**
 * The stall limit of `docs/implementation/queue-stall-limit-plan.md` in the real `fixora-worker`: a
 * process of its built entry point, started again after each end as the host does, over the real
 * outbox, dispatcher and queue. A job that ends the process each time is set aside and recorded
 * while the process still has restarts left, other jobs are done, and a person can deliver it
 * again. What is not the job's fault (a stop, a hard end, a process that stands still) does not set
 * it aside. The media worker: `apps/ai-worker/src/media/crashing-job.integration.test.ts`.
 *
 * Needs `pnpm build` first, `DATABASE_URL` and `REDIS_URL`; fails closed without them.
 */
const ENTRY = fileURLToPath(new URL('../../worker/dist/main.js', import.meta.url));

function redisUrl(): string {
  const raw = process.env.REDIS_URL;
  if (raw === undefined || raw === '') {
    throw new Error('REDIS_URL must be set; the crashing job suite fails closed without it');
  }
  return raw;
}

function must<T>(value: T | undefined | null): T {
  if (value === undefined || value === null) throw new Error('expected a value');
  return value;
}

async function until(what: string, check: () => Promise<boolean>, ms = 60_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

const logger = createLogger({
  identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
  sink: createMemorySink(),
});

describe('a job that ends its process, in the real worker', () => {
  let api: IdentityApi | undefined;
  let connection: QueueConnection | undefined;
  let worker: TestHostedProcess | undefined;
  const w = (): TestHostedProcess => must(worker);

  beforeAll(async () => {
    api = await startIdentityApi({});
    connection = createQueueConnection({
      config: { REDIS_URL: new SecretValue(redisUrl()) },
      logger,
    });
    worker = createTestHostedProcess({
      entry: ENTRY,
      // the lock lasts two seconds: twice the time limit
      env: workerSource({
        databaseUrl: testDatabaseUrl(),
        redisUrl: redisUrl(),
        env: {
          EVENT_CONSUMER_CONCURRENCY: '4',
          EVENT_CONSUMER_MAX_ATTEMPTS: '8',
          EVENT_CONSUMER_JOB_TIMEOUT_MS: '1000',
        },
      }),
      running: 'fixora-worker consumer runner running',
      stalledIntervalMs: 300,
    });
  });
  afterEach(async () => {
    await w().kill();
    w().plant({});
  });
  afterAll(async () => {
    try {
      await worker?.close();
      await connection?.close();
    } finally {
      await api?.close();
    }
  });

  /** A submitted case: one event for the worker. Answers the event's id. */
  async function submit(): Promise<string> {
    const diagnosis = createDiagnosisApplication({
      database: must(api).database,
      logger,
      telemetry: NOOP_TELEMETRY,
      outbox: createOutbox({
        contracts: loadEventContracts({ repositoryRoot: must(findRepositoryRoot(process.cwd())) }),
      }),
      governance: {
        settings: { maxEvidenceReturns: 1, maxWaitSeconds: null },
        mediaLimits: TEST_MEDIA_LIMITS,
      },
      consent: createStaticMediaConsent(),
      safety: createStaticSafetyPolicy(),
      objectStore: createMemoryObjectStore({ ttlSeconds: 900 }),
    });
    const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
      runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
        must(api).database.transaction(work),
      );
    const actor = { type: 'user', userId: randomUUID() } as const;
    const propertyContext = {
      propertyId: randomUUID(),
      householdId: randomUUID(),
      version: 1,
      scope: { geography: { country: 'US', state: 'TX', market: 'houston' } },
      archived: false,
      hasEquipment: () => Promise.resolve(true),
    };
    // one transaction, so the worker sees the case's two events at the same time
    return inTx(async (tx) => {
      const created = await diagnosis.commands.createDiagnosticCase(tx, {
        actor,
        body: {},
        propertyContext,
      });
      const caseId = created.data.diagnostic_case_id;
      await diagnosis.commands.submitDiagnosticCase(tx, {
        actor,
        operationId: randomUUID(),
        caseId,
        body: { expected_version: created.data.version },
        propertyContext,
      });
      const { rows } = await tx.query<{ id: string }>(
        `SELECT id FROM platform.outbox_events WHERE aggregate_id = $1
          AND event_type LIKE '%diagnostic_case_submitted'`,
        [caseId],
      );
      return must(rows[0]).id;
    });
  }

  const job = (eventId: string, field: string): Promise<string | null> =>
    must(connection).client.hget(`${queuePrefix('development')}:core-jobs:${eventId}`, field);
  const stalls = async (eventId: string): Promise<number> =>
    Number((await job(eventId, 'stc')) ?? 0);
  const inHand = (eventId: string): Promise<void> =>
    until('the job is in hand', async () => Number((await job(eventId, 'ats')) ?? 0) > 0);
  const finished = (eventId: string): Promise<void> =>
    until('the job is finished', async () => (await job(eventId, 'finishedOn')) !== null);
  const failures = async (eventId: string) =>
    (
      await must(api).database.transaction((tx) =>
        tx.query<{
          job_type: string;
          status: string;
          last_error_code: string;
          attempt_count: number;
        }>(
          `SELECT job_type, status, last_error_code, attempt_count FROM platform.job_failures
            WHERE job_id = $1 ORDER BY job_type`,
          [eventId],
        ),
      )
    ).rows;

  test('it is recorded after four ends, other jobs are done meanwhile, and it can be delivered again', async () => {
    const crashing = await submit();
    w().plant({ crash: [crashing] });
    await w().start();
    await until('the first end', () => Promise.resolve(w().ends > 0));
    const others = [await submit(), await submit()];
    await until('the record', async () => (await failures(crashing)).length > 0);
    others.push(await submit());
    for (const other of others) {
      await finished(other);
      expect(await failures(other)).toEqual([]);
    }
    expect(w().ends).toBe(4);
    expect(w().givenUp).toBe(false);
    const recorded = await failures(crashing);
    expect(recorded.length).toBeGreaterThan(0);
    for (const row of recorded) {
      expect(row.job_type).toMatch(/^event-consumer:/);
      expect(row).toMatchObject({ status: 'open', last_error_code: 'EVENT_JOB_STALLED' });
    }

    // the cause is gone: a person asks for the delivery
    const requests = await must(api).database.transaction(async (tx) => {
      const ids: string[] = [];
      for (const row of recorded) {
        const result = await requestEventRedelivery(tx, {
          eventId: crashing,
          consumer: row.job_type.replace('event-consumer:', ''),
          requestedByUserId: randomUUID(),
          now: new Date(),
          markerWindow: null,
        });
        if (result.outcome !== 'requested') throw new Error(result.outcome);
        ids.push(result.redelivery.id);
      }
      return ids;
    });
    for (const id of requests) {
      const status = async () =>
        (await must(api).database.transaction((tx) => readEventRedelivery(tx, id)))?.status;
      await until('the redelivery', async () => (await status()) !== 'REQUESTED');
      expect(await status()).toBe('DELIVERED');
    }
    expect((await failures(crashing)).map((row) => row.status)).toEqual(
      recorded.map(() => 'resolved'),
    );
    expect(w().ends).toBe(4);
  }, 180_000);

  test('its record is written also when the process ends while it is being written', async () => {
    const crashing = await submit();
    w().plant({ crash: [crashing], record: { [crashing]: 60_000 } });
    await w().start();
    await until(
      'the record is being written',
      async () => Number(await job(crashing, 'ats')) === 5,
    );
    await w().kill();
    expect(await failures(crashing)).toEqual([]);

    w().plant({ crash: [crashing] });
    const before = w().ends;
    await w().start();
    await until('the record', async () => (await failures(crashing)).length > 0);
    for (const row of await failures(crashing)) {
      expect(row).toMatchObject({ status: 'open', last_error_code: 'EVENT_JOB_STALLED' });
    }
    await finished(crashing);
    // it was not run again
    expect(w().ends).toBe(before);
  }, 120_000);

  test('when recording its end ends the process too, other jobs are done and the sweep records it', async () => {
    const crashing = await submit();
    w().plant({ crash: [crashing], record: { [crashing]: 'end' } });
    const before = w().ends;
    await w().start();
    await until('the first end', () => Promise.resolve(w().ends > before));
    const earlier = await submit();
    await finished(earlier);
    // the sweep looks each minute, at jobs that ended a minute ago
    await until(
      'the record of the sweep',
      async () => w().givenUp || (await failures(crashing)).length > 0,
      200_000,
    );
    expect(w().givenUp).toBe(false);
    // four by the job, two by recording its end, one by the last try after BullMQ ended the job
    expect(w().ends - before).toBe(7);
    const recorded = await failures(crashing);
    expect(recorded.length).toBeGreaterThan(0);
    for (const row of recorded) {
      expect(row).toMatchObject({ status: 'open', last_error_code: 'EVENT_JOB_STALLED' });
    }
    const later = await submit();
    await finished(later);
    for (const other of [earlier, later]) expect(await failures(other)).toEqual([]);
    expect(w().ends - before).toBe(7);
  }, 300_000);

  test('a stop that waits for the job is no stall; an end that does not wait is one, and the job is done', async () => {
    const waited = await submit();
    // half of the time a job may take: the other half is for the job itself
    w().plant({ hold: { [waited]: 500 } });
    await w().start();
    await inHand(waited);
    expect(await w().stop()).toBe(0);
    expect(await job(waited, 'finishedOn')).not.toBeNull();
    expect(await stalls(waited)).toBe(0);

    const cut = await submit();
    // three new versions in a row, each while this job is in hand, however long it takes to see it
    w().plant({ beside: [cut] });
    for (const count of [0, 1, 2]) {
      await w().start();
      await until(
        'the job is in hand again',
        async () => Number(await job(cut, 'ats')) === count + 1,
      );
      await w().kill();
    }
    w().plant({});
    await w().start();
    await finished(cut);
    expect(await stalls(cut)).toBe(3);
    expect(await failures(cut)).toEqual([]);
  }, 180_000);

  test('a process that stands still for longer than the lock is one stall, and the job is done', async () => {
    const paused = await submit();
    w().plant({ hold: { [paused]: 500 } });
    await w().start();
    await inHand(paused);
    w().signal('SIGSTOP');
    await new Promise((resolve) => setTimeout(resolve, 4_000));
    w().signal('SIGCONT');
    await finished(paused);
    expect(await stalls(paused)).toBeLessThanOrEqual(1);
    expect(await failures(paused)).toEqual([]);
  }, 120_000);

  /** Section 5 of the plan. */
  test('jobs in hand at the same time are counted too, and each has its record', async () => {
    const healthy = [await submit(), await submit(), await submit()];
    const crashing = await submit();
    w().plant({
      crash: [crashing],
      // whichever is taken first, and however long it takes, all four are in hand at each end
      beside: healthy,
    });
    const before = w().ends;
    await w().start();
    for (const id of [crashing, ...healthy]) {
      await finished(id);
      await until('its record', async () => (await failures(id)).length > 0);
      expect((await failures(id))[0]).toMatchObject({
        status: 'open',
        last_error_code: 'EVENT_JOB_STALLED',
      });
    }
    expect(w().ends - before).toBe(4);
  }, 120_000);
});
