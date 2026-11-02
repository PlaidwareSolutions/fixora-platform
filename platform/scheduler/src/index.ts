/**
 * @fixora/platform-scheduler (FIX-DATA-007).
 *
 * The minimal scheduler of the worker deployables (decisions D7, D8): `createScheduler` runs each
 * `ScheduledJob` at start and again `intervalMs` after its previous run ended, never overlapping in
 * one process and on one instance at a time through a row lease on `platform.scheduled_jobs`
 * (migration `0011`) that lasts twice the job's run bound. Each run gets a fresh correlation, and its
 * start, end, outcome, summary and correlation are recorded in the job's run-state row. The
 * scheduler declares `scheduler.ticks.skipped`, `scheduler.run.duration` and
 * `scheduler.last_success.age`. Server-only; no cron framework, queue or Redis, and nothing here
 * knows what a job does.
 */
export {
  JOB_NAME_PATTERN,
  MAX_INTERVAL_MS,
  MAX_JOB_NAME_LENGTH,
  RUN_OUTCOMES,
  assertScheduledJob,
  isJobName,
  isRunOutcome,
  leaseMsOf,
} from './job.js';
export type { JobRunContext, JobRunResult, RunOutcome, ScheduledJob } from './job.js';
export {
  SCHEDULER_INSTRUMENTS,
  SCHEDULER_LAST_SUCCESS_AGE,
  SCHEDULER_RUN_DURATION,
  SCHEDULER_TICKS_SKIPPED,
} from './metrics.js';
export { acquireJobLease, finishJobRun, readJobRunState } from './run-state.js';
export type {
  AcquireLeaseInput,
  AcquireLeaseResult,
  FinishRunInput,
  FinishRunResult,
  JobRunState,
  LastSuccess,
} from './run-state.js';
export { createScheduler, runFailureCode } from './scheduler.js';
export type { Scheduler, SchedulerOptions, TickReport } from './scheduler.js';
