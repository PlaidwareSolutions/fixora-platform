import type { JsonValue } from '@fixora/platform-database';
import { isRecord } from '@fixora/shared-types';

/**
 * The outcome of one run, as `platform.scheduled_jobs.last_outcome` stores it (FIX-DATA-007 D7):
 * `running` while a run holds the lease, then one of the four end states.
 */
export const RUN_OUTCOMES = Object.freeze([
  'succeeded',
  'partial',
  'failed',
  'interrupted',
] as const);

export type RunOutcome = (typeof RUN_OUTCOMES)[number];

/** A job name: lower-case kebab-case of at most 64 characters (the table's CHECK and the metric label). */
export const JOB_NAME_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
export const MAX_JOB_NAME_LENGTH = 64;

/**
 * The longest interval a job may ask for: `setTimeout` clamps anything above 2^31 - 1 ms to 1 ms,
 * which would turn a long interval into a busy loop.
 */
export const MAX_INTERVAL_MS = 2_147_483_647;

/** What one run of a job is given (FIX-DATA-007 D8). */
export interface JobRunContext {
  /** Aborts when the scheduler stops: the job finishes its current unit of work and returns `interrupted`. */
  readonly signal: AbortSignal;
  /** The run's fresh correlation id, also the ambient correlation of every log line and audit row of the run. */
  readonly correlationId: string;
  /** The job's run bound in milliseconds. */
  readonly runBoundMs: number;
  /** Whether the run has used its bound; the job checks it between units of work and returns `interrupted`. */
  boundReached(): boolean;
}

/** What a run reports; the summary is stored as `last_summary` and holds counts and codes only. */
export interface JobRunResult {
  readonly outcome: RunOutcome;
  readonly summary: JsonValue;
}

/**
 * A job the scheduler runs (FIX-DATA-007 D8). It runs once as soon as the scheduler starts, then
 * again `intervalMs` after the previous run ended, never twice at once in one process, and on one
 * replica at a time through the row lease of `platform.scheduled_jobs`, which lasts twice
 * `runBoundMs` so a run that respects its bound never outlives it and a crashed run frees it.
 * `run` reports its outcome; a rejection is recorded as `failed` with its stable code.
 */
export interface ScheduledJob {
  readonly name: string;
  readonly intervalMs: number;
  readonly runBoundMs: number;
  run(context: JobRunContext): Promise<JobRunResult>;
}

export function isJobName(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length <= MAX_JOB_NAME_LENGTH && JOB_NAME_PATTERN.test(value)
  );
}

export function isRunOutcome(value: unknown): value is RunOutcome {
  return (RUN_OUTCOMES as readonly unknown[]).includes(value);
}

/** The lease a run of `job` takes: twice its run bound. */
export function leaseMsOf(job: Pick<ScheduledJob, 'runBoundMs'>): number {
  return job.runBoundMs * 2;
}

const wholeIn = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;

/** A `TypeError` naming the rule, never a value, for a job the scheduler cannot run. */
export function assertScheduledJob(job: unknown, where: string): asserts job is ScheduledJob {
  if (!isRecord(job)) throw new TypeError(`${where}: each job must be an object`);
  if (!isJobName(job.name)) {
    throw new TypeError(
      `${where}: a job name must be lower-case kebab-case of at most ${String(MAX_JOB_NAME_LENGTH)} characters`,
    );
  }
  if (!wholeIn(job.intervalMs, 1, MAX_INTERVAL_MS)) {
    throw new TypeError(
      `${where}: job ${job.name} intervalMs must be an integer from 1 to ${String(MAX_INTERVAL_MS)}`,
    );
  }
  if (!wholeIn(job.runBoundMs, 1, Math.floor(MAX_INTERVAL_MS / 2))) {
    throw new TypeError(
      `${where}: job ${job.name} runBoundMs must be a positive integer whose double fits a timer`,
    );
  }
  if (typeof job.run !== 'function') {
    throw new TypeError(`${where}: job ${job.name} needs run(context)`);
  }
}
