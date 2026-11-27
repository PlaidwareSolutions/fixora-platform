import { createLogger, createMemorySink } from '@fixora/platform-observability';
import type { Database, Transaction } from '@fixora/platform-database';
import type { JobRunContext } from '@fixora/platform-scheduler';
import { describe, expect, test } from 'vitest';

import {
  CLAIM_SLA_MONITOR_JOB_NAME,
  CLAIM_SLA_MONITOR_SETTINGS,
  CLAIM_SLA_REPORT_MESSAGE,
  claimSlaReport,
  createClaimSlaMonitorJob,
} from './claim-sla-monitor.js';

/*
 * FIX-RISK-009 decision D-12 (OD-W6-16: "ClaimSLAMonitor has no target and only reports"): the job's
 * report over stubbed reads. Every waiting state is reported, zero when empty; ages are whole
 * seconds; the transaction it is given is used for one read only (any other statement throws); a
 * failed read is `failed` and logged at warn; a stopped run reads nothing.
 */

const AT = new Date('2026-11-27T15:00:00.000Z');
const identity = {
  service_name: 'fixora-worker',
  service_version: 't',
  environment: 'development',
} as const;

function context(stopped = false): JobRunContext {
  const controller = new AbortController();
  if (stopped) controller.abort();
  return {
    signal: controller.signal,
    correlationId: '7c1d3e5f-2a4b-4c6d-8e0f-000000090009',
    runBoundMs: 1000,
    boundReached: () => false,
  };
}

/** A database whose transaction refuses every statement: the job may only call the stubbed read. */
function database(transactions: { count: number }): Pick<Database, 'transaction'> {
  const tx = {
    query: () => Promise.reject(new Error('the monitor sent a statement')),
  } as unknown as Transaction;
  return {
    transaction: (work: (t: Transaction) => Promise<unknown>) => {
      transactions.count += 1;
      return work(tx);
    },
  } as Pick<Database, 'transaction'>;
}

describe('FIX-RISK-009 ClaimSLAMonitor', () => {
  test('its cadence is an hourly engineering constant with a ten-minute bound, not a target', () => {
    expect(CLAIM_SLA_MONITOR_JOB_NAME).toBe('trust-risk-claim-sla-monitor');
    expect(CLAIM_SLA_MONITOR_SETTINGS).toEqual({ intervalMs: 3_600_000, runBoundMs: 600_000 });
  });

  test('claimSlaReport names every waiting state, zero when empty, ages in whole seconds', () => {
    expect(
      claimSlaReport(
        [
          { status: 'OPEN', count: 2, oldestOpenedAt: new Date(AT.getTime() - 90_500) },
          { status: 'REVIEW', count: 1, oldestOpenedAt: new Date(AT.getTime() + 5_000) },
        ],
        AT,
      ),
    ).toEqual([
      { status: 'OPEN', count: 2, oldestAgeSeconds: 90 },
      { status: 'EVIDENCE_GATHERING', count: 0, oldestAgeSeconds: null },
      { status: 'REVIEW', count: 1, oldestAgeSeconds: 0 },
      { status: 'DECISION', count: 0, oldestAgeSeconds: null },
      { status: 'REMEDIATION', count: 0, oldestAgeSeconds: null },
    ]);
  });

  test('a run reads once, logs the report and succeeds; it writes nothing', async () => {
    const sink = createMemorySink();
    const transactions = { count: 0 };
    const job = createClaimSlaMonitorJob({
      database: database(transactions),
      logger: createLogger({ identity, sink }),
      clock: () => AT,
      claims: {
        summarizeOpen: () =>
          Promise.resolve([
            { status: 'DECISION', count: 3, oldestOpenedAt: new Date(AT.getTime() - 3_600_000) },
          ]),
      },
    });
    const result = await job.run(context());
    expect(result).toEqual({
      outcome: 'succeeded',
      summary: {
        reported: 5,
        waiting: 3,
        open: 0,
        evidence_gathering: 0,
        review: 0,
        decision: 3,
        remediation: 0,
      },
    });
    expect(transactions.count).toBe(1);
    const line = sink.records.find((record) => record.message === CLAIM_SLA_REPORT_MESSAGE);
    expect(line).toMatchObject({
      job: CLAIM_SLA_MONITOR_JOB_NAME,
      waiting: 3,
      decision_count: 3,
      decision_oldest_age_seconds: 3600,
      open_count: 0,
      open_oldest_age_seconds: null,
    });
    // no target exists, so nothing is compared or flagged
    expect(JSON.stringify(sink.records)).not.toMatch(/breach|overdue|target/i);
  });

  test('a failed read is failed, logged at warn with its code, and reports nothing', async () => {
    const sink = createMemorySink();
    const job = createClaimSlaMonitorJob({
      database: database({ count: 0 }),
      logger: createLogger({ identity, sink }),
      claims: { summarizeOpen: () => Promise.reject(new TypeError('down')) },
    });
    expect(await job.run(context())).toEqual({
      outcome: 'failed',
      summary: { reported: 0, error_code: 'TypeError' },
    });
    expect(sink.records.map((record) => [record.level, record.message])).toEqual([
      ['warn', 'claim sla report read failed'],
    ]);
  });

  test('a stopped run is interrupted and reads nothing', async () => {
    const transactions = { count: 0 };
    const job = createClaimSlaMonitorJob({
      database: database(transactions),
      logger: createLogger({ identity, sink: createMemorySink() }),
      claims: { summarizeOpen: () => Promise.reject(new Error('read')) },
    });
    expect((await job.run(context(true))).outcome).toBe('interrupted');
    expect(transactions.count).toBe(0);
  });

  test('a missing database or logger is a TypeError at construction', () => {
    expect(() => createClaimSlaMonitorJob({} as never)).toThrow(TypeError);
    expect(() => createClaimSlaMonitorJob({ database: database({ count: 0 }) } as never)).toThrow(
      TypeError,
    );
  });
});
