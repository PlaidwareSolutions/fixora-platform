import * as testing from '@fixora/platform-database/testing';
import type { Transaction } from '@fixora/platform-database';
import { NOOP_TELEMETRY, createLogger, createMemorySink } from '@fixora/platform-observability';
import { type ScheduledJob, createScheduler } from '@fixora/platform-scheduler';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  type IntelligenceApplication,
  composeIntelligenceApplication,
} from '../../contracts/application.js';
import {
  CONSUMED_EVENT_TYPES,
  OPERATIONAL_EVENT_COUNTS,
  PROJECTED_EVENT_TYPES,
} from '../../contracts/events.js';
import { projectionRepository } from '../../infrastructure/repositories/projection-repository.js';
import {
  deferred,
  newId,
  rejection,
  useTestDatabase,
} from '../../infrastructure/repositories/intelligence.test-support.js';
import {
  type WorkerHarness,
  composeWorkerFor,
  consumerNamed,
  deliver,
  envelopeOf,
  jobContext,
  withContext,
} from './application.test-support.js';
import { EVALUATION_CONSUMERS } from './evaluation-consumers.js';
import { projectionConsumerName } from './projection-consumers.js';

/**
 * FIX-INT-005 plan D-13 (requirement step 4; specification section 17; AC "failure isolation is
 * tested"): an Intelligence job or consumer that is stuck, failing or out of space never blocks or
 * slows a diagnosis, booking, work order or payment path.
 *
 * - The scheduler runs each job in a loop of its own (FIX-DATA-007): while the rebuild job waits
 *   on a source that does not answer, with its transaction and its lock on the projection held, a
 *   stand-in service job on the same scheduler keeps its interval (the loops are independent; the
 *   stand-in writes a table of its own, so this part shows scheduling, not locking). The locking
 *   part is the inventory: every relation lock of the waiting Intelligence backend is on an
 *   `intelligence` relation (or a catalog), none stronger than a row-level mode, and it holds no
 *   advisory lock, so no service table waits on it. What does wait is Intelligence's own: a
 *   projection consumer of the same instant, which lands when the job lets go.
 *   **With the scripted source.** The composed source (`apps/worker`) reads the outbox table in
 *   the job's transaction, which adds an `ACCESS SHARE` lock on that one platform table: a read
 *   lock that no insert, update or delete of an outbox row waits on.
 * - A full table (PostgreSQL's `disk_full`, raised by a trigger for the test): the consumer's
 *   delivery fails and is kept for the runner's retry, the job run ends `partial` with a code, and
 *   the service stand-in commits throughout. Space back, the same delivery and the next run succeed.
 * - A consumer that fails on a malformed event writes nothing and leaves no lock behind.
 * - A consumer is never part of its producer's transaction: it runs after the producer's commit
 *   under the platform consumer runner (FIX-INT-004 D-2; `bootstrap.integration.test.ts`).
 */
describe('FIX-INT-005: failure isolation from the service paths', () => {
  const handle = useTestDatabase(testing, { beforeAll, afterAll });
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    withContext(() => handle.inTx(work));
  let h: WorkerHarness;
  let staff: IntelligenceApplication;
  const ticks: number[] = [];
  let failedTicks = 0;
  const service: ScheduledJob = {
    name: 'service-stand-in',
    intervalMs: 200,
    runBoundMs: 5_000,
    run: async () => {
      const started = Date.now();
      try {
        await handle
          .db()
          .transaction((tx) => tx.query('INSERT INTO public.isolation_probe (at) VALUES (now())'));
        ticks.push(Date.now() - started);
      } catch {
        failedTicks += 1;
      }
      return { outcome: 'succeeded', summary: {} };
    },
  };
  const logger = () =>
    createLogger({
      identity: {
        service_name: 'fixora-worker',
        service_version: 'test',
        environment: 'development',
      },
      sink: createMemorySink(),
    });
  const safety = (marketId: string | null = null) =>
    envelopeOf({ eventType: PROJECTED_EVENT_TYPES.SAFETY_ESCALATED ?? '', payload: {}, marketId });
  const project = (envelope: ReturnType<typeof envelopeOf>) =>
    deliver(
      handle.db(),
      consumerNamed(h.worker.projectionConsumers, projectionConsumerName('SAFETY_ESCALATED')),
      envelope,
    );
  const factCount = async (): Promise<number> => {
    const projection = await inTx((tx) =>
      projectionRepository.findProjection(tx, OPERATIONAL_EVENT_COUNTS),
    );
    if (projection === undefined) return 0;
    return (await inTx((tx) => projectionRepository.listFacts(tx, projection.id, 1000))).length;
  };
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  beforeAll(async () => {
    h = composeWorkerFor(handle.db(), {
      jobs: { intervalMs: 1_000, runBoundMs: 30_000, pageSize: 3, settleMs: 3_600_000 },
    });
    staff = composeIntelligenceApplication({
      database: handle.db(),
      logger: h.logger,
      minimumGroupSize: null,
    });
    await inTx((tx) =>
      tx.query('CREATE TABLE IF NOT EXISTS public.isolation_probe (at timestamptz NOT NULL)'),
    );
  });
  afterAll(async () => {
    await handle.inTx((tx) => tx.query('DROP TABLE IF EXISTS public.isolation_probe'));
  });

  test("step 4: a rebuild stuck on its source neither blocks nor slows a service write; its locks are Intelligence's only, and only Intelligence's own consumer waits", async () => {
    for (let i = 0; i < 4; i += 1) h.source.add(safety(newId()));
    // the source never answers until the gate opens
    const gate = deferred();
    const reached = deferred();
    const readAfter = h.source.readAfter.bind(h.source);
    h.source.readAfter = async (tx, input) => {
      reached.resolve();
      await gate.promise;
      return readAfter(tx, input);
    };
    const scheduler = createScheduler({
      database: handle.db(),
      logger: logger(),
      telemetry: NOOP_TELEMETRY,
      jobs: [h.worker.rebuildProjectionJob, service],
    });
    const stop = new AbortController();
    const loop = withContext(() => scheduler.run(stop.signal));
    let waiting: Promise<unknown> | undefined;
    try {
      await reached.promise;
      await wait(200);
      // while the Intelligence step waits with its transaction open, what does its backend lock?
      const locks = await handle.db().transaction((tx) =>
        tx.query<{ schema: string; relation: string; mode: string }>(
          `SELECT n.nspname AS schema, c.relname AS relation, l.mode
             FROM pg_locks l
             JOIN pg_class c ON c.oid = l.relation
             JOIN pg_namespace n ON n.oid = c.relnamespace
             JOIN pg_stat_activity a ON a.pid = l.pid
            WHERE l.locktype = 'relation' AND a.state = 'idle in transaction'
              AND a.query ILIKE '%intelligence.%'
              AND a.pid <> pg_backend_pid()`,
        ),
      );
      expect(locks.rows.length).toBeGreaterThan(0);
      expect(
        locks.rows.filter((row) => row.schema !== 'intelligence' && row.schema !== 'pg_catalog'),
      ).toEqual([]);
      // and none of them is a table lock: row-level work only, which no other table's writer and
      // no reader of an `intelligence` table waits on
      expect(
        [...new Set(locks.rows.map((row) => row.mode))].filter(
          (mode) => !['AccessShareLock', 'RowShareLock', 'RowExclusiveLock'].includes(mode),
        ),
      ).toEqual([]);
      // the job takes no advisory lock (the person's lock is the consumers', never a job's)
      const advisory = await handle.db().transaction((tx) =>
        tx.query<{ n: string }>(
          `SELECT count(*)::text AS n FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
            WHERE l.locktype = 'advisory' AND a.state = 'idle in transaction'
              AND a.query ILIKE '%intelligence.%' AND a.pid <> pg_backend_pid()`,
        ),
      );
      expect(advisory.rows[0]?.n).toBe('0');

      // Intelligence's own consumer of the same instant waits on the projection row
      const facts = await factCount();
      let landed = false;
      waiting = project(safety()).then((outcome) => {
        landed = true;
        return outcome;
      });
      const before = ticks.length;
      await wait(2_000);
      expect(landed).toBe(false);
      expect(await factCount()).toBe(facts);
      // ~10 ticks at 200 ms in 2 s; at least 5, each write quick, none failed
      expect(ticks.length - before).toBeGreaterThanOrEqual(5);
      expect(Math.max(...ticks)).toBeLessThan(1_000);
      expect(failedTicks).toBe(0);
    } finally {
      gate.resolve();
      stop.abort();
      await loop;
      h.source.readAfter = readAfter;
    }
    // released, the consumer lands and the rebuild completes on its own
    expect(await waiting).toMatchObject({ outcome: 'applied', result: 'applied' });
    await withContext(() => h.worker.rebuildProjectionJob.run(jobContext()));
    const projection = await inTx((tx) =>
      projectionRepository.findProjection(tx, OPERATIONAL_EVENT_COUNTS),
    );
    expect(projection?.state).toBe('CURRENT');
  }, 30_000);

  test('a full table: the consumer delivery fails and is kept for retry, the job run ends partial, and the service write commits throughout; space back, both succeed', async () => {
    // PostgreSQL's own failure for a table that cannot grow (SQLSTATE 53100), raised for the test
    await inTx(async (tx) => {
      await tx.query(
        `CREATE FUNCTION public.isolation_disk_full() RETURNS trigger LANGUAGE plpgsql AS $$
         BEGIN RAISE EXCEPTION 'could not extend file: No space left on device' USING ERRCODE = 'disk_full'; END $$`,
      );
      await tx.query(
        'CREATE TRIGGER isolation_disk_full BEFORE INSERT ON intelligence.analytics_facts FOR EACH ROW EXECUTE FUNCTION public.isolation_disk_full()',
      );
    });
    const scheduler = createScheduler({
      database: handle.db(),
      logger: logger(),
      telemetry: NOOP_TELEMETRY,
      jobs: [service],
    });
    const stop = new AbortController();
    const loop = withContext(() => scheduler.run(stop.signal));
    const envelope = safety(newId());
    h.source.add(envelope);
    const facts = await factCount();
    try {
      const before = ticks.length;
      // the consumer: its transaction rolls back, the marker with it, so the runner retries
      expect(await rejection(project(envelope))).toBeInstanceOf(Error);
      // the job: staff start a rebuild (the facts are dropped); its replay cannot write one either
      const current = await inTx((tx) =>
        projectionRepository.findProjection(tx, OPERATIONAL_EVENT_COUNTS),
      );
      if (current === undefined) throw new Error('no projection');
      await inTx((tx) =>
        staff.commands.rebuildProjection(tx, {
          actor: { type: 'user', userId: newId() },
          projectionKey: OPERATIONAL_EVENT_COUNTS,
          expectedVersion: current.version,
          body: { expected_version: current.version, reason: 'isolation proof' },
        }),
      );
      const failed = await withContext(() => h.worker.rebuildProjectionJob.run(jobContext()));
      expect(failed).toMatchObject({
        outcome: 'partial',
        summary: { events_replayed: 0, completed: 0, failed: 1 },
      });
      expect(await factCount()).toBe(0);
      await wait(1_000);
      expect(ticks.length - before).toBeGreaterThanOrEqual(3);
      expect(failedTicks).toBe(0);
    } finally {
      stop.abort();
      await loop;
      await handle.inTx(async (tx) => {
        await tx.query('DROP TRIGGER isolation_disk_full ON intelligence.analytics_facts');
        await tx.query('DROP FUNCTION public.isolation_disk_full()');
      });
    }
    expect(facts).toBeGreaterThan(0);
    // space back: the same delivery is applied (it was never marked), and the next run completes
    expect(await project(envelope)).toMatchObject({ outcome: 'applied', result: 'applied' });
    expect(await withContext(() => h.worker.rebuildProjectionJob.run(jobContext()))).toMatchObject({
      outcome: 'succeeded',
      summary: { completed: 1, failed: 0 },
    });
    expect(await factCount()).toBe(h.source.events.length);
  }, 30_000);

  test('a consumer failing on a malformed event writes nothing, leaves no lock behind and does not stop the next event', async () => {
    const consumer = consumerNamed(h.worker.evaluationConsumers, EVALUATION_CONSUMERS.caseCreated);
    const user = newId();
    h.consent.grant(user);
    const malformed = envelopeOf({
      eventType: CONSUMED_EVENT_TYPES.DIAGNOSTIC_CASE_CREATED,
      payload: { diagnostic_case_id: 'not-a-uuid', created_by_user_id: user },
    });
    for (let i = 0; i < 3; i += 1) {
      expect(await rejection(deliver(handle.db(), consumer, malformed))).toBeInstanceOf(TypeError);
    }
    const held = await handle.db().transaction((tx) =>
      tx.query<{ n: string }>(
        `SELECT count(*)::text AS n FROM pg_locks l JOIN pg_class c ON c.oid = l.relation
           JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'intelligence' AND l.pid <> pg_backend_pid()`,
      ),
    );
    expect(held.rows[0]?.n).toBe('0');
    const good = envelopeOf({
      eventType: CONSUMED_EVENT_TYPES.DIAGNOSTIC_CASE_CREATED,
      payload: { diagnostic_case_id: newId(), created_by_user_id: user, property_id: newId() },
    });
    expect(await deliver(handle.db(), consumer, good)).toMatchObject({
      outcome: 'applied',
      result: 'applied',
    });
  });
});
