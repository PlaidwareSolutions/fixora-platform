import type { Database } from '@fixora/platform-database';
import { isAppError } from '@fixora/platform-errors';
import { type EventConsumer, readProcessedEvents } from '@fixora/platform-idempotency';
import {
  type Logger,
  type Telemetry,
  defineCounter,
  describeError,
} from '@fixora/platform-observability';
import {
  EVENT_REDELIVERY_EVENT_NOT_FOUND,
  EVENT_REDELIVERY_EXPIRED,
  type EventRedelivery,
  type MarkerWindow,
  type PendingRedeliveriesPosition,
  completeEventRedelivery,
  isPastRedeliveryDeadline,
  readPendingEventRedeliveries,
  readPublishedEvent,
  resolveJobFailure,
} from '@fixora/platform-outbox';
import type { JobRunContext, JobRunResult, ScheduledJob } from '@fixora/platform-scheduler';
import { isRecord } from '@fixora/shared-types';

import type { ConsumerRouter, RedeliveryResult } from './consumers.js';
import { EVENT_REDISPATCH_JOB_NAME } from './redispatch.js';

/**
 * The operator's redelivery job (G-PLAT-EVT-REDELIVER-1, plan decisions D-4 to D-7). PostgreSQL
 * decides what is delivered: the API records a request in `platform.event_redeliveries`; this job
 * reads the pending requests oldest first, loads the stored envelope from the outbox, re-checks the
 * age, from the earlier of when the event was recorded and published (review M-1), against the
 * consumer marker window less one hour (D-6; no limit while the marker class is deferred) and calls the router's `redeliver`, which runs ONLY the named consumer, in this process,
 * under `consumeOnce`. It never publishes to Redis and never touches the sweep's mark. Each outcome
 * is written to its request in a transaction of its own. After DELIVERED or ALREADY_APPLIED, when
 * every consumer that reads the event's version now has a marker, an open `event-redispatch` expiry
 * record of the event is resolved. A crash between a delivery and its outcome write delivers again
 * on the next run, where `consumeOnce` answers ALREADY_APPLIED (D-7). One log line per request: ids,
 * the consumer, the outcome and the code; never the payload or the operator's reason. Each request
 * is isolated (review m-1): a programming or data error (a non-AppError such as a TypeError from a
 * malformed stored row) finishes that request REFUSED (`EVENT_CONTRACT_VIOLATION`); any other error
 * (a database failure) leaves it REQUESTED for the next run, and the run goes on to the next one.
 */

export const EVENT_REDELIVERY_JOB_NAME = 'event-redelivery';

const CONTRACT_VIOLATION = 'EVENT_CONTRACT_VIOLATION';

/** Engineering constants (D-4): no worker variable, so no deployment change. */
export const EVENT_REDELIVERY_SETTINGS = Object.freeze({
  intervalMs: 15_000,
  runBoundMs: 10_000,
  pageSize: 20,
});

/**
 * The settings the worker runs with (review M-2): one delivery is bounded by the consumer job
 * timeout, and the job stops taking requests at its run bound, so a run can last up to the bound plus
 * one timeout. The bound is at least twice the timeout, which keeps that worst case (1.5 x the bound)
 * inside the scheduler's lease (2 x the bound), and the interval stays above the bound.
 */
export function redeliverySettingsFor(consumerJobTimeoutMs: number): RedeliverySettings {
  if (!Number.isSafeInteger(consumerJobTimeoutMs) || consumerJobTimeoutMs < 1) {
    throw new TypeError(
      'redeliverySettingsFor: the consumer job timeout must be a positive integer',
    );
  }
  const runBoundMs = Math.max(EVENT_REDELIVERY_SETTINGS.runBoundMs, 2 * consumerJobTimeoutMs);
  return Object.freeze({
    intervalMs: Math.max(EVENT_REDELIVERY_SETTINGS.intervalMs, runBoundMs + 5_000),
    runBoundMs,
    pageSize: EVENT_REDELIVERY_SETTINGS.pageSize,
  });
}

export const EVENTS_REDELIVERY_OUTCOMES = defineCounter({
  name: 'events.redelivery.outcomes',
  unit: '1',
  description: 'Operator redelivery requests finished, by outcome (G-PLAT-EVT-REDELIVER-1)',
  labels: ['status'],
});

export interface RedeliverySettings {
  readonly intervalMs: number;
  readonly runBoundMs: number;
  /** Requests read per page, 1 to 1000. */
  readonly pageSize: number;
}

export interface RedeliveryJobOptions {
  readonly database: Pick<Database, 'transaction'>;
  readonly router: Pick<ConsumerRouter, 'redeliver'>;
  /** The registered consumers, to decide whether every reader of the event has applied it. */
  readonly consumers: readonly EventConsumer[];
  readonly logger: Logger;
  readonly telemetry: Telemetry;
  readonly settings: RedeliverySettings;
  /** The consumer marker window (`CONSUMER_MARKER_WINDOW`), or `null` while it is deferred. */
  readonly markerWindow: MarkerWindow | null;
  readonly clock?: () => Date;
}

export function createRedeliveryJob(options: RedeliveryJobOptions): ScheduledJob {
  if (!isRecord(options) || !isRecord(options.database) || !isRecord(options.router)) {
    throw new TypeError('createRedeliveryJob: database and router are required');
  }
  const { settings } = options;
  if (
    !Number.isSafeInteger(settings.intervalMs) ||
    !Number.isSafeInteger(settings.runBoundMs) ||
    settings.runBoundMs < 1 ||
    settings.runBoundMs >= settings.intervalMs ||
    !Number.isSafeInteger(settings.pageSize) ||
    settings.pageSize < 1 ||
    settings.pageSize > 1000
  ) {
    throw new TypeError(
      'createRedeliveryJob: settings need a run bound below the interval and a page size from 1 to 1000',
    );
  }
  const { database, router, markerWindow } = options;
  const logger = options.logger.child({ component: 'event-redelivery' });
  const clock = options.clock ?? (() => new Date());
  const outcomes = options.telemetry.counter(EVENTS_REDELIVERY_OUTCOMES);
  const byType = new Map<string, EventConsumer[]>();
  for (const consumer of options.consumers) {
    byType.set(consumer.eventType, [...(byType.get(consumer.eventType) ?? []), consumer]);
  }

  /** The outcome of one request, decided against the stored event (D-5, D-6). */
  async function decide(
    request: EventRedelivery,
  ): Promise<{ readonly result: RedeliveryResult; readonly correlationId: string | null }> {
    const stored = await database.transaction((tx) => readPublishedEvent(tx, request.eventId));
    if (stored === null) {
      // the row expired (30 days after delivery) or was never published: nothing to deliver
      return {
        result: { status: 'REFUSED', code: EVENT_REDELIVERY_EVENT_NOT_FOUND.code },
        correlationId: null,
      };
    }
    const correlationId = stored.envelope.correlation_id;
    if (isPastRedeliveryDeadline(stored.anchor, clock(), markerWindow)) {
      return { result: { status: 'REFUSED', code: EVENT_REDELIVERY_EXPIRED.code }, correlationId };
    }
    const result = await router.redeliver(stored.envelope, request.consumer);
    if (result.status === 'DELIVERED' || result.status === 'ALREADY_APPLIED') {
      const readers = (byType.get(stored.envelope.event_type) ?? [])
        .filter((c) => c.versions.includes(stored.envelope.event_version))
        .map((c) => c.name);
      await database.transaction(async (tx) => {
        const processed = await readProcessedEvents(tx, {
          consumers: readers,
          eventIds: [request.eventId],
        });
        if (readers.every((name) => processed.has(`${name}|${request.eventId}`))) {
          await resolveJobFailure(tx, EVENT_REDISPATCH_JOB_NAME, request.eventId);
        }
      });
    }
    return { result, correlationId };
  }

  async function run(context: JobRunContext): Promise<JobRunResult> {
    const totals = {
      requests: 0,
      delivered: 0,
      already_applied: 0,
      failed: 0,
      refused: 0,
      errors: 0,
    };
    const summary = (extra?: string) => ({
      ...totals,
      ...(extra === undefined ? {} : { stopped: extra }),
    });
    const stop = (): boolean => context.signal.aborted || context.boundReached();
    /** One request, isolated from the others (review m-1). */
    async function handle(request: EventRedelivery): Promise<void> {
      let decided: { readonly result: RedeliveryResult; readonly correlationId: string | null };
      try {
        decided = await decide(request);
      } catch (error) {
        if (isAppError(error)) {
          // transient (a database failure): stays REQUESTED, taken again on the next run (D-7)
          totals.errors += 1;
          logger.warn('event redelivery request failed', {
            redelivery_id: request.id,
            event_id: request.eventId,
            consumer: request.consumer,
            ...describeError(error),
          });
          return;
        }
        // not retryable: a malformed stored row would fail the same way on every run
        decided = { result: { status: 'REFUSED', code: CONTRACT_VIOLATION }, correlationId: null };
        logger.warn('event redelivery request unreadable', {
          redelivery_id: request.id,
          event_id: request.eventId,
          consumer: request.consumer,
          error_name: error instanceof Error ? error.name : 'unknown',
        });
      }
      const { result, correlationId } = decided;
      const code = result.status === 'FAILED' || result.status === 'REFUSED' ? result.code : null;
      let written: boolean;
      try {
        written = await database.transaction((tx) =>
          completeEventRedelivery(tx, {
            redeliveryId: request.id,
            status: result.status,
            outcomeCode: code,
            completedAt: clock(),
          }),
        );
      } catch (error) {
        // the outcome is not written: the request stays REQUESTED and the next run repeats it,
        // where consumeOnce answers ALREADY_APPLIED for a delivery already made (D-7)
        totals.errors += 1;
        logger.warn('event redelivery outcome not written', {
          redelivery_id: request.id,
          event_id: request.eventId,
          consumer: request.consumer,
          ...describeError(error),
        });
        return;
      }
      totals.requests += 1;
      if (result.status === 'DELIVERED') totals.delivered += 1;
      else if (result.status === 'ALREADY_APPLIED') totals.already_applied += 1;
      else if (result.status === 'FAILED') totals.failed += 1;
      else totals.refused += 1;
      outcomes.add(1, { status: result.status });
      logger[
        result.status === 'DELIVERED' || result.status === 'ALREADY_APPLIED' ? 'info' : 'warn'
      ]('event redelivery', {
        redelivery_id: request.id,
        event_id: request.eventId,
        consumer: request.consumer,
        ...(correlationId === null ? {} : { correlation_id: correlationId }),
        outcome: result.status,
        ...(code === null ? {} : { error_code: code }),
        ...(written ? {} : { already_finished: true }),
      });
    }

    let after: PendingRedeliveriesPosition | undefined;
    try {
      while (!stop()) {
        const page = await database.transaction((tx) =>
          readPendingEventRedeliveries(tx, {
            limit: settings.pageSize,
            ...(after === undefined ? {} : { after }),
          }),
        );
        for (const request of page) {
          if (stop()) return { outcome: 'interrupted', summary: summary('bound') };
          await handle(request);
        }
        const last = page.at(-1);
        if (last === undefined || page.length < settings.pageSize) break;
        after = { requestedAt: last.requestedAt, id: last.id };
      }
    } catch (error) {
      // reading the page failed: what was written stays written; the pending requests stay
      // REQUESTED and the next run takes them again
      logger.warn('event redelivery run failed', describeError(error));
      return { outcome: 'failed', summary: summary(isAppError(error) ? error.code : 'UNKNOWN') };
    }
    if (totals.errors > 0) return { outcome: 'failed', summary: summary('request_errors') };
    return { outcome: stop() ? 'interrupted' : 'succeeded', summary: summary() };
  }

  return Object.freeze({
    name: EVENT_REDELIVERY_JOB_NAME,
    intervalMs: settings.intervalMs,
    runBoundMs: settings.runBoundMs,
    run,
  });
}
