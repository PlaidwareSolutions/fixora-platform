import type { AppEnvironment } from '@fixora/platform-config';
import { AppError } from '@fixora/platform-errors';
import { type Logger, describeError } from '@fixora/platform-observability';
import { isRecord } from '@fixora/shared-types';
import { DelayedError, type Job, Worker } from 'bullmq';

import { EVENT_CONSUMER_TIMEOUT, EVENT_JOB_STALLED, REDIS_COMMAND_FAILED } from './errors.js';
import type { QueueConnection } from './queue-connection.js';
import { DEFAULT_EVENT_QUEUE, type QueueName, isQueueName, queuePrefix } from './topology.js';

/**
 * The consumer side of the event pipeline (FIX-ID-004 decision D8): a BullMQ worker on one approved
 * queue that hands each job to `process`, with its own attempts, back-off and per-job timeout. It
 * knows no consumer, contract or database: the worker deployable's router decides what a job means
 * (`apps/worker`), and BullMQ stays behind this package (Constitution: vendor SDKs behind adapters).
 *
 * - **Attempts.** Jobs are published with BullMQ's single attempt (FIX-EVT-003). The attempt number
 *   is BullMQ's `attemptsStarted`, which a stalled redelivery also counts. A failure with attempts
 *   left moves the job to delayed for `min(base * 2^(attempt - 1), max)` ms and it is delivered
 *   again; the last attempt's failure calls `onExhausted` and the job then completes, so the
 *   authoritative record is the caller's (`platform.job_failures`), not BullMQ's failed set. If
 *   `onExhausted` throws (the record cannot be written) the job does not complete: it is delayed
 *   for the maximum back-off and delivered again, so no event is lost without a record.
 * - **Timeout.** `process` is raced against `jobTimeoutMs`; a timeout is `EVENT_CONSUMER_TIMEOUT`
 *   and counts as an attempt. The abandoned promise is caught (no unhandled rejection); the caller
 *   bounds its own transaction (`SET LOCAL statement_timeout`), and a late commit is safe because
 *   consumers are idempotent.
 * - **Stalls.** The lock lasts twice the timeout. A job whose lock ended while it was in hand (its
 *   process ended, or could not reach Redis) is a stall. The first `MAX_STALLED_COUNT` are delivered
 *   again; one more, and the job does not reach `process` at its next pickup: it goes to `onExhausted`
 *   with `EVENT_JOB_STALLED`, and completes once that has succeeded, like a last attempt. BullMQ's
 *   own limit, which ends a job before anything is recorded, is set above it as a backstop. A stall
 *   is counted over the life of the job and an ordinary failure is none
 *   (`docs/implementation/queue-stall-limit-plan.md`).
 * - **Retention.** Completed and failed jobs are removed after `jobRetentionMs`, but BullMQ does so only
 *   when another job of the queue finishes; `createFinishedJobCleaner` holds the limit on a quiet queue.
 */

export interface EventJobWorkerSettings {
  readonly concurrency: number;
  readonly maxAttempts: number;
  readonly backoffBaseMs: number;
  readonly backoffMaxMs: number;
  readonly jobTimeoutMs: number;
  readonly jobRetentionMs: number;
}

/** What `process` and `onExhausted` see of a job: never a BullMQ object. */
export interface EventJob {
  readonly id: string;
  readonly name: string;
  readonly data: unknown;
  /** 1 on the first delivery. */
  readonly attempt: number;
  /** Whether this is the last attempt `process` gets. */
  readonly final: boolean;
}

export interface EventJobWorkerOptions {
  readonly connection: QueueConnection;
  readonly environment: AppEnvironment;
  readonly logger: Logger;
  readonly settings: EventJobWorkerSettings;
  /** The queue to consume; `core-jobs` (every Wave 1 event) by default. */
  readonly queue?: QueueName;
  /** Handles one delivery; a throw is a failed attempt. */
  process(job: EventJob): Promise<void>;
  /** Records an exhausted job: its last attempt failed, or it is past the stall limit. May run again for the same job. */
  onExhausted(job: EventJob, error: unknown): Promise<void>;
  /** Test-only: a prefix replacing `fixora:{environment}:queue`, so a suite runs under its own. */
  readonly prefix?: string;
  /**
   * Test-only: how often BullMQ looks for stalled jobs, replacing its 30 s default. A job whose
   * lock lapsed (for example its pickup reply was lost while Redis was away) is redelivered at
   * that check, so this bounds the recovery time; a positive integer in milliseconds.
   */
  readonly stalledIntervalMs?: number;
}

export interface EventJobWorker {
  /** Consumes until `signal` aborts, then closes the BullMQ worker (in-flight jobs finish). */
  run(signal: AbortSignal): Promise<void>;
  /** Closes the worker; idempotent. */
  close(): Promise<void>;
}

/**
 * How often a job may lose its worker and still be delivered again. Never more than the attempts.
 * The reasons for 3 are in `docs/implementation/queue-stall-limit-plan.md`, section 4.
 */
export const MAX_STALLED_COUNT = 3;

/**
 * How much higher BullMQ's own limit is: how often the recording of a job's end may itself be
 * interrupted before BullMQ ends the job and the redispatch sweep records it. Small, because the
 * recording can be what ends the process.
 */
const RECORD_INTERRUPTIONS = 2;

const DELAY_TRIES = 3;
const DELAY_RETRY_PAUSE_MS = 100;

const positive = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;

/** The delay before attempt `attempt + 1`, after attempt `attempt` failed. */
export function eventJobBackoffMs(settings: EventJobWorkerSettings, attempt: number): number {
  const exponent = Math.min(Math.max(attempt - 1, 0), 30);
  return Math.min(settings.backoffBaseMs * 2 ** exponent, settings.backoffMaxMs);
}

function assertSettings(value: unknown): asserts value is EventJobWorkerSettings {
  if (
    !isRecord(value) ||
    ![
      'concurrency',
      'maxAttempts',
      'backoffBaseMs',
      'backoffMaxMs',
      'jobTimeoutMs',
      'jobRetentionMs',
    ].every((name) => positive(value[name])) ||
    (value.backoffMaxMs as number) < (value.backoffBaseMs as number)
  ) {
    throw new TypeError(
      'createEventJobWorker: settings must hold positive integers, with backoffMaxMs not below backoffBaseMs',
    );
  }
}

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new AppError(EVENT_CONSUMER_TIMEOUT));
    }, ms);
  });
  // the abandoned work may still settle later: never an unhandled rejection
  work.catch(() => undefined);
  return Promise.race([work, timeout]).finally(() => {
    clearTimeout(timer);
  });
}

export function createEventJobWorker(options: EventJobWorkerOptions): EventJobWorker {
  if (
    !isRecord(options) ||
    !isRecord(options.connection) ||
    typeof options.connection.close !== 'function'
  ) {
    throw new TypeError('createEventJobWorker: connection must be a QueueConnection');
  }
  if (!isRecord(options.logger) || typeof options.logger.warn !== 'function') {
    throw new TypeError('createEventJobWorker: logger must be a Logger');
  }
  if (typeof options.process !== 'function' || typeof options.onExhausted !== 'function') {
    throw new TypeError('createEventJobWorker: process and onExhausted must be functions');
  }
  assertSettings(options.settings);
  if (options.stalledIntervalMs !== undefined && !positive(options.stalledIntervalMs)) {
    throw new TypeError('createEventJobWorker: stalledIntervalMs must be a positive integer');
  }
  const queue = options.queue ?? DEFAULT_EVENT_QUEUE;
  if (!isQueueName(queue)) throw new TypeError('createEventJobWorker: queue must be approved');
  const prefix = options.prefix ?? queuePrefix(options.environment);
  const { settings, logger } = options;

  const view = (job: Job, attempt: number): EventJob =>
    Object.freeze({
      id: job.id ?? '',
      name: job.name,
      data: job.data as unknown,
      attempt,
      final: attempt >= settings.maxAttempts,
    });

  /**
   * Moves the job to delayed and signals BullMQ that it was. A failing move (not only a dropped
   * connection) is retried a few times; if it still fails the error propagates, the job fails in
   * BullMQ's retained set and the `failed` listener records it (never a silent loss).
   */
  const delay = async (job: Job, token: string, ms: number): Promise<never> => {
    let last: unknown;
    for (let tries = 0; tries < DELAY_TRIES; tries += 1) {
      try {
        await job.moveToDelayed(Date.now() + ms, token);
        throw new DelayedError();
      } catch (error) {
        if (error instanceof DelayedError) throw error;
        last = error;
        logger.warn('event worker could not delay a job', {
          queue,
          job_id: job.id ?? '',
          ...describeError(error),
        });
        await new Promise((resolve) => setTimeout(resolve, DELAY_RETRY_PAUSE_MS));
      }
    }
    throw last;
  };

  const exhaust = async (
    job: Job,
    current: EventJob,
    error: unknown,
    token: string | undefined,
  ): Promise<void> => {
    try {
      await options.onExhausted(current, error);
    } catch (recordError) {
      // the failure record could not be written (Postgres down): completing the job would lose
      // the event with no job_failures row, so it is delayed and delivered again instead; the
      // consumers are idempotent. Without a token, or if the delay itself fails, the job fails in
      // BullMQ's set (retained) and the `failed` listener tries the record again.
      logger.error('event worker could not record an exhausted job', {
        queue,
        job_id: current.id,
        ...describeError(recordError),
      });
      if (token === undefined) throw recordError;
      await delay(job, token, settings.backoffMaxMs);
    }
  };

  const stallLimit = Math.min(MAX_STALLED_COUNT, settings.maxAttempts);
  const processor = async (job: Job, token?: string): Promise<void> => {
    const attempt = Math.max(job.attemptsStarted, 1);
    const current = view(job, attempt);
    if (job.stalledCounter > stallLimit) {
      await exhaust(job, current, new AppError(EVENT_JOB_STALLED), token);
      return;
    }
    try {
      await withTimeout(options.process(current), settings.jobTimeoutMs);
    } catch (error) {
      if (!current.final && token !== undefined) {
        await delay(job, token, eventJobBackoffMs(settings, attempt));
      }
      await exhaust(job, current, error, token);
    }
  };

  const worker = new Worker(queue, processor, {
    connection: options.connection.client,
    prefix,
    autorun: false,
    concurrency: settings.concurrency,
    lockDuration: settings.jobTimeoutMs * 2,
    ...(options.stalledIntervalMs === undefined
      ? {}
      : { stalledInterval: options.stalledIntervalMs }),
    // the processor above applies the limit; this one only ends a job whose end cannot be recorded
    maxStalledCount: stallLimit + RECORD_INTERRUPTIONS,
    removeOnComplete: { age: Math.ceil(settings.jobRetentionMs / 1000) },
    removeOnFail: { age: Math.ceil(settings.jobRetentionMs / 1000) },
  });
  worker.on('error', (error: unknown) => {
    logger.warn('event worker error', {
      queue,
      ...describeError(new AppError(REDIS_COMMAND_FAILED, { cause: error })),
    });
  });
  // a job past BullMQ's own limit (it marks it with a deferred failure), or one that could be
  // neither completed nor delayed: every other processed job completes. If this record is not
  // written either, the redispatch sweep of fixora-worker writes it (`findFailedJob`)
  worker.on('failed', (job: Job | undefined, error: Error) => {
    if (job === undefined) return;
    const cause = job.deferredFailure ? new AppError(EVENT_JOB_STALLED, { cause: error }) : error;
    options
      .onExhausted(view(job, Math.max(job.attemptsStarted, 1)), cause)
      .catch((recordError: unknown) => {
        logger.error('event worker could not record an exhausted job', {
          queue,
          job_id: job.id ?? '',
          ...describeError(recordError),
        });
      });
  });

  let closed = false;
  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    await worker.close();
  };
  return Object.freeze({
    async run(signal: AbortSignal) {
      if (signal.aborted) {
        await close();
        return;
      }
      const onAbort = (): void => {
        void close();
      };
      signal.addEventListener('abort', onAbort, { once: true });
      try {
        await worker.run();
      } finally {
        signal.removeEventListener('abort', onAbort);
        await close();
      }
    },
    close,
  });
}
