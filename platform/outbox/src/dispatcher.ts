import type { EventEnvelope } from '@fixora/event-types';
import type { Database } from '@fixora/platform-database';
import { AppError, isAppError, isErrorCode } from '@fixora/platform-errors';
import { type Logger, describeError, runWithContext } from '@fixora/platform-observability';
import { isRecord } from '@fixora/shared-types';

import { claimDueEvents, markPublished, parkEvent, recordDispatchFailure } from './dispatch.js';
import { EVENT_RESTART_EXPIRED, OUTBOX_PUBLISH_TIMEOUT } from './errors.js';
import { OUTBOX_DISPATCH_JOB_TYPE, recordJobFailure } from './failures.js';
import type { MarkerWindow } from './redelivery.js';
import { isPastRestart } from './restart.js';

/**
 * The port the dispatcher publishes through (FIX-EVT-003, decision D1): one envelope in, nothing
 * back; a failure is an error. `@fixora/platform-queues` implements it over BullMQ with the event
 * id as the job id, so a republish after an interrupted tick is a no-op; the in-memory publisher on
 * `./testing` records what it is given.
 */
export interface EventPublisher {
  publish(envelope: EventEnvelope): Promise<void>;
  /** When present and `false`, a tick claims nothing: the queue is known to be down and an attempt would only be burnt. */
  isAvailable?(): boolean;
}

export interface DispatchSettings {
  /** Rows claimed per tick, 1 to 1000. */
  readonly batchSize: number;
  /** Attempts after which a row is parked, at least 1. */
  readonly maxAttempts: number;
  /** Delay after the first failure; doubles per attempt up to `backoffMaxMs`. */
  readonly backoffBaseMs: number;
  readonly backoffMaxMs: number;
  /** Upper bound on one publish; a slower queue is a failure (`OUTBOX_PUBLISH_TIMEOUT`), never a hung tick. */
  readonly publishTimeoutMs: number;
}

export interface TickResult {
  readonly claimed: number;
  readonly published: number;
  readonly failed: number;
  readonly parked: number;
  /**
   * For each row published in this tick, the milliseconds from its `recorded_at` to its publication:
   * the dispatch latency of the canonical event catalog section 29 (FIX-OBS-003, decision D3).
   */
  readonly latenciesMs: readonly number[];
}

export interface DispatcherOptions {
  readonly database: Database;
  readonly publisher: EventPublisher;
  readonly logger: Logger;
  readonly settings: DispatchSettings;
  /**
   * The consumer marker window (G-PROD-006-2): an event restarted by an operator is not published once
   * it is past the restart deadline, but parked again (`EVENT_RESTART_EXPIRED`). Without it no event is
   * held back.
   */
  readonly markerWindow?: MarkerWindow | null;
  /** The clock; the system clock by default. */
  readonly now?: () => Date;
  /** Called after every completed tick, for a bootstrap's smoke test or health signal. */
  readonly onTick?: (result: TickResult) => void;
}

export interface OutboxDispatcher {
  /** One claim-publish-mark pass in one transaction; never throws for a row's failure, only for the pass itself. */
  tick(): Promise<TickResult>;
  /** Ticks every `intervalMs` until the signal aborts; a failed pass is logged and the loop continues. */
  run(signal: AbortSignal, intervalMs: number): Promise<void>;
}

/** `min(base * 2^(attemptCount - 1), max)` for the attempt just recorded (1 for the first failure). */
export function backoffDelayMs(
  attemptCount: number,
  backoffBaseMs: number,
  backoffMaxMs: number,
): number {
  if (!Number.isSafeInteger(attemptCount) || attemptCount < 1) {
    throw new TypeError('backoffDelayMs: attemptCount must be a positive integer');
  }
  return Math.min(backoffBaseMs * 2 ** (attemptCount - 1), backoffMaxMs);
}

/** The stable code a failure is recorded under: an `AppError`'s taxonomy code, otherwise `UNKNOWN`. Never a message. */
export function failureCode(error: unknown): string {
  return isAppError(error) && isErrorCode(error.code) ? error.code : 'UNKNOWN';
}

/** Rejects with `OUTBOX_PUBLISH_TIMEOUT` when the publish outlives its bound; the late outcome is ignored. */
export function withPublishTimeout(publish: Promise<void>, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new AppError(OUTBOX_PUBLISH_TIMEOUT));
    }, timeoutMs);
    publish.then(
      () => {
        clearTimeout(timer);
        resolve();
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}

function assertSettings(settings: unknown): asserts settings is DispatchSettings {
  if (!isRecord(settings))
    throw new TypeError('createOutboxDispatcher: settings must be an object');
  const positiveInt = (value: unknown, min: number, max: number) =>
    typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;
  if (!positiveInt(settings.batchSize, 1, 1000)) {
    throw new TypeError(
      'createOutboxDispatcher: settings.batchSize must be an integer between 1 and 1000',
    );
  }
  if (!positiveInt(settings.maxAttempts, 1, 1_000_000)) {
    throw new TypeError('createOutboxDispatcher: settings.maxAttempts must be a positive integer');
  }
  if (!positiveInt(settings.backoffBaseMs, 1, Number.MAX_SAFE_INTEGER)) {
    throw new TypeError(
      'createOutboxDispatcher: settings.backoffBaseMs must be a positive integer',
    );
  }
  if (
    !positiveInt(settings.backoffMaxMs, 1, Number.MAX_SAFE_INTEGER) ||
    (settings.backoffMaxMs as number) < (settings.backoffBaseMs as number)
  ) {
    throw new TypeError(
      'createOutboxDispatcher: settings.backoffMaxMs must be an integer not below backoffBaseMs',
    );
  }
  if (!positiveInt(settings.publishTimeoutMs, 1, Number.MAX_SAFE_INTEGER)) {
    throw new TypeError(
      'createOutboxDispatcher: settings.publishTimeoutMs must be a positive integer',
    );
  }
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

/**
 * The outbox dispatcher (FIX-EVT-003, decision D3). A tick is one transaction: claim due rows,
 * publish each inside its event's correlation, mark it published, or record the failure with
 * back-off and, at the maximum attempts, park it and write the failure record. A crash before the
 * commit republishes on the next tick, which the job id makes a no-op. Rows are never deleted. A
 * publish is bounded by `publishTimeoutMs`, so an unreachable queue is a recorded failure, never a
 * tick that holds its row locks or blocks the worker's shutdown. A failure of the bookkeeping
 * statements themselves (a database error) propagates: the transaction is already aborted and the
 * next tick starts afresh.
 */
export function createOutboxDispatcher(options: DispatcherOptions): OutboxDispatcher {
  if (
    !isRecord(options) ||
    !isRecord(options.database) ||
    typeof options.database.transaction !== 'function'
  ) {
    throw new TypeError('createOutboxDispatcher: database must be a Database');
  }
  if (!isRecord(options.publisher) || typeof options.publisher.publish !== 'function') {
    throw new TypeError('createOutboxDispatcher: publisher must implement publish(envelope)');
  }
  if (!isRecord(options.logger) || typeof options.logger.info !== 'function') {
    throw new TypeError('createOutboxDispatcher: logger must be a Logger');
  }
  assertSettings(options.settings);
  if (options.now !== undefined && typeof options.now !== 'function') {
    throw new TypeError('createOutboxDispatcher: now must be a function returning a Date');
  }
  const { database, publisher, logger, settings } = options;
  const now = options.now ?? (() => new Date());
  const onTick = options.onTick;
  const markerWindow = options.markerWindow ?? null;

  const dispatcher: OutboxDispatcher = {
    async tick() {
      const startedAt = now();
      const counts = { claimed: 0, published: 0, failed: 0, parked: 0 };
      const latenciesMs: number[] = [];
      if (publisher.isAvailable?.() === false) {
        logger.warn('outbox dispatch tick skipped: the queue connection is not available');
        const skipped: TickResult = Object.freeze({ ...counts, latenciesMs: Object.freeze([]) });
        onTick?.(skipped);
        return skipped;
      }
      await database.transaction(async (tx) => {
        const claimed = await claimDueEvents(tx, { now: startedAt, limit: settings.batchSize });
        counts.claimed = claimed.length;
        for (const { envelope, attemptCount } of claimed) {
          const context = {
            correlation_id: envelope.correlation_id,
            ...(envelope.causation_id === null ? {} : { causation_id: envelope.causation_id }),
          };
          await runWithContext(context, async () => {
            const tooOld = await isPastRestart(
              tx,
              {
                eventId: envelope.event_id,
                recordedAt: new Date(envelope.recorded_at),
                now: now(),
              },
              markerWindow,
            );
            try {
              if (tooOld) throw new AppError(EVENT_RESTART_EXPIRED);
              await withPublishTimeout(publisher.publish(envelope), settings.publishTimeoutMs);
            } catch (error) {
              const code = failureCode(error);
              const attempts = attemptCount + 1;
              const failedAt = now();
              if (tooOld || attempts >= settings.maxAttempts) {
                await parkEvent(tx, envelope.event_id, { code, parkedAt: failedAt });
                await recordJobFailure(tx, {
                  jobType: OUTBOX_DISPATCH_JOB_TYPE,
                  jobId: envelope.event_id,
                  entityType: envelope.aggregate_type,
                  entityId: envelope.aggregate_id,
                  code,
                  attemptCount: attempts,
                  failedAt,
                  correlationId: envelope.correlation_id,
                });
                counts.parked += 1;
                const message = tooOld
                  ? 'outbox dispatch parked: the restarted event is too old to publish'
                  : 'outbox dispatch parked after the maximum attempts';
                logger.error(message, {
                  event_id: envelope.event_id,
                  event_type: envelope.event_type,
                  attempt_count: attempts,
                  ...describeError(error),
                });
              } else {
                const nextAttemptAt = new Date(
                  failedAt.getTime() +
                    backoffDelayMs(attempts, settings.backoffBaseMs, settings.backoffMaxMs),
                );
                await recordDispatchFailure(tx, envelope.event_id, { code, nextAttemptAt });
                counts.failed += 1;
                logger.warn('outbox dispatch failed; retrying later', {
                  event_id: envelope.event_id,
                  event_type: envelope.event_type,
                  attempt_count: attempts,
                  next_attempt_at: nextAttemptAt.toISOString(),
                  ...describeError(error),
                });
              }
              return;
            }
            const publishedAt = now();
            await markPublished(tx, envelope.event_id, publishedAt);
            counts.published += 1;
            latenciesMs.push(
              Math.max(0, publishedAt.getTime() - new Date(envelope.recorded_at).getTime()),
            );
          });
        }
      });
      const result: TickResult = Object.freeze({
        ...counts,
        latenciesMs: Object.freeze([...latenciesMs]),
      });
      const level = result.claimed === 0 ? 'debug' : 'info';
      logger[level]('outbox dispatch tick', {
        ...counts,
        duration_ms: now().getTime() - startedAt.getTime(),
      });
      onTick?.(result);
      return result;
    },
    async run(signal, intervalMs) {
      if (!Number.isSafeInteger(intervalMs) || intervalMs < 1) {
        throw new TypeError('run: intervalMs must be a positive integer');
      }
      while (!signal.aborted) {
        try {
          await dispatcher.tick();
        } catch (error) {
          logger.error('outbox dispatch tick failed; the loop continues', describeError(error));
        }
        await sleep(intervalMs, signal); // resolves at once when the signal aborts; the loop condition ends it
      }
    },
  };
  return Object.freeze(dispatcher);
}
