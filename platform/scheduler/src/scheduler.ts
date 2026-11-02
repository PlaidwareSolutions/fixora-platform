import { randomUUID } from 'node:crypto';

import { type Database, type JsonValue, jsonParam } from '@fixora/platform-database';
import { isAppError, isErrorCode } from '@fixora/platform-errors';
import {
  type LogValue,
  type Logger,
  type Telemetry,
  describeError,
  runWithContext,
} from '@fixora/platform-observability';
import { isRecord } from '@fixora/shared-types';

import {
  type JobRunContext,
  type RunOutcome,
  type ScheduledJob,
  assertScheduledJob,
  isRunOutcome,
  leaseMsOf,
} from './job.js';
import {
  SCHEDULER_LAST_SUCCESS_AGE,
  SCHEDULER_RUN_DURATION,
  SCHEDULER_TICKS_SKIPPED,
} from './metrics.js';
import { type LastSuccess, acquireJobLease, finishJobRun } from './run-state.js';

export interface SchedulerOptions {
  readonly database: Database;
  readonly logger: Logger;
  readonly telemetry: Telemetry;
  /** The jobs this process runs; names unique. */
  readonly jobs: readonly ScheduledJob[];
  /** A clock in milliseconds for durations and the run bound; `Date.now` by default (tests inject one). */
  readonly now?: () => number;
}

/** What one tick of a job did. */
export type TickReport =
  /** Another instance holds the lease: nothing ran; the skip was counted. */
  | { readonly status: 'skipped' }
  /** The lease could not be read or taken (the database failed): nothing ran; logged. */
  | { readonly status: 'unavailable' }
  /** The job ran; `recorded` is `false` when its run state could not be written. */
  | { readonly status: 'ran'; readonly outcome: RunOutcome; readonly recorded: boolean };

export interface Scheduler {
  /**
   * Runs every job at once, then each again `intervalMs` after its previous run ended, until the
   * signal aborts. A run in progress is given the signal, finishes its current unit of work and is
   * recorded; `run` resolves once every lease is released. It never rejects.
   */
  run(signal: AbortSignal): Promise<void>;
  /** One tick of one job, outside the loop (tests); never rejects for a registered job. */
  tick(jobName: string, signal?: AbortSignal): Promise<TickReport>;
}

/** The stable code a failure is recorded under: an `AppError`'s taxonomy code, otherwise `UNKNOWN`. Never a message. */
export function runFailureCode(error: unknown): string {
  return isAppError(error) && isErrorCode(error.code) ? error.code : 'UNKNOWN';
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/** A summary the run-state column can hold: JSON, as `jsonParam` accepts it. */
const isSummary = (value: unknown): value is JsonValue => {
  try {
    jsonParam(value as JsonValue);
    return true;
  } catch {
    return false;
  }
};

/**
 * The minimal scheduler of FIX-DATA-007 (decision D8): no cron framework, no queue, no Redis. Each
 * tick of a job takes the row lease of `platform.scheduled_jobs` (decision D7); when another
 * instance holds it, the tick is skipped and counted (`scheduler.ticks.skipped`); otherwise the job
 * runs inside `runWithContext` with a fresh correlation id, and its outcome, summary and end are
 * recorded and the lease released by its token. A job that rejects is recorded `failed` with its
 * stable code and the loop continues. Every tick reads the last success for
 * `scheduler.last_success.age`, so every replica reports it; every run records
 * `scheduler.run.duration`. A telemetry or logging fault never fails a run.
 */
export function createScheduler(options: SchedulerOptions): Scheduler {
  if (!isRecord(options)) throw new TypeError('createScheduler: options must be an object');
  const database: unknown = options.database;
  if (!isRecord(database) || typeof database.transaction !== 'function') {
    throw new TypeError('createScheduler: database must be a Database');
  }
  if (!isRecord(options.logger) || typeof options.logger.info !== 'function') {
    throw new TypeError('createScheduler: logger must be a Logger');
  }
  if (!isRecord(options.telemetry) || typeof options.telemetry.counter !== 'function') {
    throw new TypeError('createScheduler: telemetry must be a Telemetry');
  }
  if (!Array.isArray(options.jobs)) throw new TypeError('createScheduler: jobs must be an array');
  const jobs = new Map<string, ScheduledJob>();
  for (const job of options.jobs as readonly unknown[]) {
    assertScheduledJob(job, 'createScheduler');
    if (jobs.has(job.name)) {
      throw new TypeError(`createScheduler: job ${job.name} is registered twice`);
    }
    jobs.set(job.name, job);
  }
  if (options.now !== undefined && typeof options.now !== 'function') {
    throw new TypeError('createScheduler: now must be a function returning milliseconds');
  }
  const { logger, telemetry } = options;
  const db = options.database;
  const now = options.now ?? (() => Date.now());
  const skipped = telemetry.counter(SCHEDULER_TICKS_SKIPPED);
  const duration = telemetry.histogram(SCHEDULER_RUN_DURATION);
  const age = telemetry.gauge(SCHEDULER_LAST_SUCCESS_AGE);
  const observe = (record: () => void): void => {
    try {
      record();
    } catch {
      // telemetry never fails the work it observes
    }
  };
  const recordAge = (job: string, state: LastSuccess): void => {
    if (state.lastSucceededAt === null) return;
    const ms = Math.max(0, state.databaseNow.getTime() - state.lastSucceededAt.getTime());
    observe(() => {
      age.set(ms, { job });
    });
  };

  const runJob = async (
    job: ScheduledJob,
    signal: AbortSignal,
    correlationId: string,
  ): Promise<{ outcome: RunOutcome; summary: JsonValue }> => {
    const started = now();
    const context: JobRunContext = Object.freeze({
      signal,
      correlationId,
      runBoundMs: job.runBoundMs,
      boundReached: () => now() - started >= job.runBoundMs,
    });
    try {
      const result: unknown = await job.run(context);
      if (!isRecord(result) || !isRunOutcome(result.outcome) || !isSummary(result.summary)) {
        throw new TypeError(
          `job ${job.name} must resolve with { outcome, summary }, a run outcome and a JSON summary`,
        );
      }
      return { outcome: result.outcome, summary: result.summary };
    } catch (error) {
      logger.error('scheduled job failed', { job: job.name, ...describeError(error) });
      return { outcome: 'failed', summary: { error_code: runFailureCode(error) } };
    }
  };

  const tickJob = (job: ScheduledJob, signal: AbortSignal): Promise<TickReport> => {
    const correlationId = randomUUID();
    const token = randomUUID();
    return runWithContext({ correlation_id: correlationId, job: job.name }, async () => {
      let lease;
      try {
        lease = await db.transaction((tx) =>
          acquireJobLease(tx, { job: job.name, token, leaseMs: leaseMsOf(job), correlationId }),
        );
      } catch (error) {
        logger.error('scheduled job could not take its lease; this tick is skipped', {
          job: job.name,
          ...describeError(error),
        });
        return Object.freeze({ status: 'unavailable' as const });
      }
      recordAge(job.name, lease);
      if (!lease.acquired) {
        observe(() => {
          skipped.add(1, { job: job.name });
        });
        logger.debug('scheduled job skipped: another instance holds its lease', {
          job: job.name,
        });
        return Object.freeze({ status: 'skipped' as const });
      }
      const started = now();
      const { outcome, summary } = await runJob(job, signal, correlationId);
      const durationMs = Math.max(0, now() - started);
      let recorded = false;
      try {
        const finished = await db.transaction((tx) =>
          finishJobRun(tx, { job: job.name, token, outcome, summary }),
        );
        if (finished.recorded) {
          recorded = true;
          recordAge(job.name, finished);
        } else {
          logger.warn('scheduled job lost its lease before it finished; its run was not recorded', {
            job: job.name,
          });
        }
      } catch (error) {
        logger.error(
          'scheduled job could not record its run; its lease frees itself when it expires',
          { job: job.name, ...describeError(error) },
        );
      }
      observe(() => {
        duration.record(durationMs, { job: job.name, outcome });
      });
      const level = outcome === 'succeeded' || outcome === 'interrupted' ? 'info' : 'warn';
      logger[level]('scheduled job finished', {
        job: job.name,
        outcome,
        duration_ms: durationMs,
        summary: summary as LogValue,
      });
      return Object.freeze({ status: 'ran' as const, outcome, recorded });
    });
  };

  const safeTick = async (job: ScheduledJob, signal: AbortSignal): Promise<TickReport> => {
    try {
      return await tickJob(job, signal);
    } catch (error) {
      // only a logging fault can reach here; the loop must outlive it
      try {
        logger.error('scheduled job tick failed; the loop continues', {
          job: job.name,
          ...describeError(error),
        });
      } catch {
        // nothing left to report to
      }
      return Object.freeze({ status: 'unavailable' as const });
    }
  };

  return Object.freeze({
    async run(signal: AbortSignal): Promise<void> {
      await Promise.all(
        [...jobs.values()].map(async (job) => {
          while (!signal.aborted) {
            await safeTick(job, signal);
            await sleep(job.intervalMs, signal); // resolves at once on abort; the condition ends the loop
          }
        }),
      );
    },
    tick(jobName: string, signal: AbortSignal = new AbortController().signal) {
      const job = jobs.get(jobName);
      if (job === undefined) {
        return Promise.reject(new TypeError('tick: no job of that name is registered'));
      }
      return safeTick(job, signal);
    },
  });
}
