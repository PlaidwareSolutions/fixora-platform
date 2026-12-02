import { randomUUID } from 'node:crypto';

import * as testing from '@fixora/platform-database/testing';
import type { Transaction } from '@fixora/platform-database';
import { NOOP_TELEMETRY, createLogger, createMemorySink } from '@fixora/platform-observability';
import { type ScheduledJob, createScheduler } from '@fixora/platform-scheduler';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { recipientRepository } from '../../infrastructure/repositories/recipient-repository.js';
import {
  deferred,
  useTestDatabase,
} from '../../infrastructure/repositories/growth.test-support.js';
import type { FrequencyPolicyAnswer } from '../ports/ports.js';
import {
  PERMIT,
  TEST_FRESHNESS,
  composeWorkerFor,
  job,
  newStaff,
  running,
  withContext,
} from './application.test-support.js';

/**
 * FIX-GROW-005 plan D-11 (requirement step 6; AC "failure isolation from service operations is
 * tested"): a Growth job that is stuck (a port that does not answer) or failing never blocks or
 * slows a service path.
 *
 * - The scheduler runs each job in a loop of its own (FIX-DATA-007): while the send job waits on
 *   Trust & Risk with a transaction open, a stand-in service job (a write to a table of its own,
 *   as a service request, assignment, work order or payment path does) keeps its interval and
 *   commits every tick.
 * - What a waiting Growth step holds in PostgreSQL is Growth's alone: every relation lock of its
 *   backend is on a `growth` relation (or a catalog), so no service table row or page waits on it.
 * - The terminal failure (a refusing or missing candidate source, a contract fault) pauses the run
 *   and writes the OD-W9-24 audit row: `jobs.integration.test.ts` (FIX-GROW-004 D-9, D-10).
 */
describe('FIX-GROW-005: failure isolation from service operations', () => {
  const handle = useTestDatabase(testing, { beforeAll, afterAll });
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    withContext(() => handle.inTx(work));

  test("step 6: a send job stuck on its port neither blocks nor slows a service write; its locks are Growth's only", async () => {
    const w = composeWorkerFor(handle.db(), {
      consentFreshness: TEST_FRESHNESS,
      jobs: { intervalMs: 1_000, runBoundMs: 30_000, pageSize: 100 },
    });
    w.scripted.frequency = PERMIT;
    const people = newStaff(w.scripted);
    const run = await running(w.app, inTx, people);
    const userId = randomUUID();
    const propertyId = randomUUID();
    w.scripted.reachable(userId, propertyId);
    const { recipient } = await inTx((tx) =>
      recipientRepository.createRecipient(tx, {
        campaignRunId: run.runId,
        recipientUserId: userId,
        propertyId,
      }),
    );
    await inTx((tx) =>
      w.app.commands.evaluateRecipient(tx, {
        actor: job,
        recipientId: recipient.id,
        operationId: randomUUID(),
      }),
    );

    // the send's frequency read never answers until the gate opens
    const gate = deferred();
    const reached = deferred();
    // the send reads the contact port first, inside its transaction: the step has begun
    w.scripted.onContactRead = () => {
      reached.resolve();
    };
    w.scripted.frequency = (async (): Promise<FrequencyPolicyAnswer> => {
      await gate.promise;
      return PERMIT;
    })();

    // a service path stand-in: a table of its own, one committed write per tick
    await inTx((tx) =>
      tx.query('CREATE TABLE IF NOT EXISTS public.isolation_probe (at timestamptz NOT NULL)'),
    );
    const ticks: number[] = [];
    const service: ScheduledJob = {
      name: 'service-stand-in',
      intervalMs: 200,
      runBoundMs: 5_000,
      run: async () => {
        const started = Date.now();
        await handle
          .db()
          .transaction((tx) => tx.query('INSERT INTO public.isolation_probe (at) VALUES (now())'));
        ticks.push(Date.now() - started);
        return { outcome: 'succeeded', summary: {} };
      },
    };
    const scheduler = createScheduler({
      database: handle.db(),
      logger: createLogger({
        identity: {
          service_name: 'fixora-worker',
          service_version: 'test',
          environment: 'development',
        },
        sink: createMemorySink(),
      }),
      telemetry: NOOP_TELEMETRY,
      jobs: [w.worker.processCampaignRecipientsJob, service],
    });
    const stop = new AbortController();
    const loop = withContext(() => scheduler.run(stop.signal));
    try {
      await reached.promise;
      // let the contact answer land and the frequency read begin
      await new Promise((resolve) => setTimeout(resolve, 200));
      // while the Growth step waits with its transaction open, what does its backend lock?
      const locks = await handle.db().transaction((tx) =>
        tx.query<{ schema: string; relation: string; mode: string }>(
          `SELECT n.nspname AS schema, c.relname AS relation, l.mode
             FROM pg_locks l
             JOIN pg_class c ON c.oid = l.relation
             JOIN pg_namespace n ON n.oid = c.relnamespace
             JOIN pg_stat_activity a ON a.pid = l.pid
            WHERE l.locktype = 'relation' AND a.state = 'idle in transaction'
              AND a.query ILIKE '%growth.%'
              AND a.pid <> pg_backend_pid()`,
        ),
      );
      expect(locks.rows.length).toBeGreaterThan(0);
      const foreign = locks.rows.filter(
        (row) => row.schema !== 'growth' && row.schema !== 'pg_catalog',
      );
      expect(foreign).toEqual([]);

      const before = ticks.length;
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      // ~10 ticks at 200 ms in 2 s; at least 5, each write quick
      expect(ticks.length - before).toBeGreaterThanOrEqual(5);
      expect(Math.max(...ticks)).toBeLessThan(1_000);
      expect((await w.app.queries.getRecipientStatus(recipient.id)).state).toBe('ELIGIBLE');
    } finally {
      gate.resolve();
      stop.abort();
      await loop;
      await inTx((tx) => tx.query('DROP TABLE IF EXISTS public.isolation_probe'));
    }
    // released, the step completes on its own
    expect((await w.app.queries.getRecipientStatus(recipient.id)).state).toBe('SEND_REQUESTED');
  }, 30_000);
});
