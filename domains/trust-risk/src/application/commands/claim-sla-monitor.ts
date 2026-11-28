import type { Database } from '@fixora/platform-database';
import type { LogFields, Logger } from '@fixora/platform-observability';
import type { JobRunContext, JobRunResult, ScheduledJob } from '@fixora/platform-scheduler';
import { isRecord } from '@fixora/shared-types';

import type { ClaimRepository } from '../../domain/aggregates/claim-repository.js';
import { claimRepository } from '../../infrastructure/repositories/claim-repository.js';
import { errorCodeOf } from './command-support.js';

/**
 * `ClaimSLAMonitor` (FIX-RISK-009 decision D-12; Trust & Risk specification section 16; OD-W6-16
 * placeholder: "`ClaimSLAMonitor` has no target and only reports"). A scheduled job of
 * `fixora-worker`: one run reads, in one transaction, the number of claims in each state but
 * `CLOSED` and the opening instant of the oldest in each, and writes one log line
 * `claim sla report` with the counts and the oldest age in whole seconds. **It has no target,
 * compares nothing against one and writes nothing**: no row, no audit record, no event, no
 * notification. A failed read is logged at `warn` with its code and the run is `failed`; the next
 * run reads again. The cadence is an engineering constant (`CLAIM_SLA_MONITOR_SETTINGS`), as the
 * Supply jobs' (no variable, no deployment change).
 */

export const CLAIM_SLA_MONITOR_JOB_NAME = 'trust-risk-claim-sla-monitor';

/** The fixed message of the report line. */
export const CLAIM_SLA_REPORT_MESSAGE = 'claim sla report';

/** Hourly, with a ten-minute bound: engineering constants, never a response target. */
export const CLAIM_SLA_MONITOR_SETTINGS = Object.freeze({
  intervalMs: 3_600_000,
  runBoundMs: 600_000,
});

/** The statuses the report names, in the order of section 5 (every state a claim can wait in). */
const REPORTED = Object.freeze([
  'OPEN',
  'EVIDENCE_GATHERING',
  'REVIEW',
  'DECISION',
  'REMEDIATION',
] as const);

/** One state of the report: how many claims wait in it and the age of the oldest, in seconds. */
export interface ClaimSlaReportEntry {
  readonly status: (typeof REPORTED)[number];
  readonly count: number;
  /** `null` when no claim is in the state. */
  readonly oldestAgeSeconds: number | null;
}

export interface ClaimSlaMonitorDeps {
  /** Trust & Risk's connection; the run reads in one transaction of its own. */
  readonly database: Pick<Database, 'transaction'>;
  readonly logger: Logger;
  /** The job clock; the system clock by default. */
  readonly clock?: () => Date;
  /** Test-only: a wrapper over the claim reads. */
  readonly claims?: Pick<ClaimRepository, 'summarizeOpen'>;
}

/** The report of one summary read at `at`: every reported state, zero when none waits in it. */
export function claimSlaReport(
  rows: readonly {
    readonly status: string;
    readonly count: number;
    readonly oldestOpenedAt: Date;
  }[],
  at: Date,
): readonly ClaimSlaReportEntry[] {
  return Object.freeze(
    REPORTED.map((status) => {
      const row = rows.find((entry) => entry.status === status);
      if (row === undefined || row.count === 0) {
        return Object.freeze({ status, count: 0, oldestAgeSeconds: null });
      }
      const age = Math.max(0, Math.floor((at.getTime() - row.oldestOpenedAt.getTime()) / 1000));
      return Object.freeze({ status, count: row.count, oldestAgeSeconds: age });
    }),
  );
}

export function createClaimSlaMonitorJob(deps: ClaimSlaMonitorDeps): ScheduledJob {
  const owner = 'createClaimSlaMonitorJob';
  if (!isRecord(deps)) throw new TypeError(`${owner}: deps must be an object`);
  const { database, logger } = deps;
  if (!isRecord(database) || typeof database.transaction !== 'function') {
    throw new TypeError(`${owner}: deps.database must be a Database`);
  }
  if (!isRecord(logger) || typeof logger.info !== 'function' || typeof logger.warn !== 'function') {
    throw new TypeError(`${owner}: deps.logger must be a Logger`);
  }
  const clock = deps.clock ?? (() => new Date());
  if (typeof clock !== 'function') throw new TypeError(`${owner}: deps.clock must be a function`);
  const claims = deps.claims ?? claimRepository;

  const log = (level: 'info' | 'warn', message: string, fields: LogFields): void => {
    try {
      logger[level](message, { domain: 'trust-risk', job: CLAIM_SLA_MONITOR_JOB_NAME, ...fields });
    } catch {
      // a failing logger never changes an outcome
    }
  };

  return Object.freeze({
    name: CLAIM_SLA_MONITOR_JOB_NAME,
    intervalMs: CLAIM_SLA_MONITOR_SETTINGS.intervalMs,
    runBoundMs: CLAIM_SLA_MONITOR_SETTINGS.runBoundMs,
    async run(context: JobRunContext): Promise<JobRunResult> {
      if (context.signal.aborted || context.boundReached()) {
        return Object.freeze({ outcome: 'interrupted', summary: { reported: 0 } });
      }
      const at = clock();
      let rows: Awaited<ReturnType<ClaimRepository['summarizeOpen']>>;
      try {
        rows = await database.transaction((tx) => claims.summarizeOpen(tx));
      } catch (error) {
        const code = errorCodeOf(error);
        log('warn', 'claim sla report read failed', { error_code: code });
        return Object.freeze({ outcome: 'failed', summary: { reported: 0, error_code: code } });
      }
      const report = claimSlaReport(rows, at);
      const waiting = report.reduce((total, entry) => total + entry.count, 0);
      const fields: Record<string, number | null> = { waiting };
      for (const entry of report) {
        const key = entry.status.toLowerCase();
        fields[`${key}_count`] = entry.count;
        fields[`${key}_oldest_age_seconds`] = entry.oldestAgeSeconds;
      }
      log('info', CLAIM_SLA_REPORT_MESSAGE, fields);
      return Object.freeze({
        outcome: 'succeeded',
        summary: {
          reported: report.length,
          waiting,
          ...Object.fromEntries(report.map((entry) => [entry.status.toLowerCase(), entry.count])),
        },
      });
    },
  });
}
