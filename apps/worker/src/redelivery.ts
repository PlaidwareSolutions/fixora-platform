import {
  DATABASE_COMMIT_UNKNOWN,
  DATABASE_SERIALIZATION_FAILURE,
  DATABASE_UNAVAILABLE,
  type Database,
} from '@fixora/platform-database';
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
  EVENT_REDELIVERY_UNREADABLE,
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
import { EVENT_REDISPATCH_JOB_NAME, type RemoteDelivery } from './redispatch.js';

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
 * is isolated (review m-1, re-review m-a and m-c): a transient database failure leaves it REQUESTED
 * for the next run; before delivery, any other `AppError` finishes it FAILED with its code and a
 * programming or data error (a malformed stored row) REFUSED (`EVENT_REDELIVERY_UNREADABLE`); after
 * delivery, a non-transient failure keeps the delivery's outcome. The run goes on to the next one.
 */

export const EVENT_REDELIVERY_JOB_NAME = 'event-redelivery';

/**
 * Re-review m-a: the database failures a later run can get past (the connection, a serialization or
 * deadlock abort, a commit whose reply was lost: every write here is idempotent, so a repeat is
 * safe). Any other `AppError` is deterministic (`DATABASE_STATEMENT_FAILED`,
 * `DATABASE_CONSTRAINT_VIOLATION`, ...): repeating it would keep the request REQUESTED for ever and
 * block a new request for the pair. A wait for a lock that reached its limit
 * (G-COM-005-62) is a `DATABASE_SERIALIZATION_FAILURE` too, and the next run tries again. No statement has
 * a limit here (only the consumer's has one, and `redeliver` answers its failures itself).
 */
export const REDELIVERY_TRANSIENT_CODES: ReadonlySet<string> = new Set([
  DATABASE_UNAVAILABLE.code,
  DATABASE_SERIALIZATION_FAILURE.code,
  DATABASE_COMMIT_UNKNOWN.code,
]);

const isTransient = (error: unknown): boolean =>
  isAppError(error) && REDELIVERY_TRANSIENT_CODES.has(error.code);

/** What `decide` reached before an error: the delivery's outcome once `redeliver` returned. */
interface Progress {
  correlationId: string | null;
  delivered: RedeliveryResult | null;
}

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
  /** The other deployables' deliveries, which an expiry record also stands for (G-OPS-004-7). */
  readonly remoteDeliveries: readonly RemoteDelivery[];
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
  async function decide(request: EventRedelivery, progress: Progress): Promise<RedeliveryResult> {
    const stored = await database.transaction((tx) => readPublishedEvent(tx, request.eventId));
    if (stored === null) {
      // the row expired (30 days after delivery) or was never published: nothing to deliver
      return { status: 'REFUSED', code: EVENT_REDELIVERY_EVENT_NOT_FOUND.code };
    }
    progress.correlationId = stored.envelope.correlation_id;
    if (isPastRedeliveryDeadline(stored.anchor, clock(), markerWindow)) {
      return { status: 'REFUSED', code: EVENT_REDELIVERY_EXPIRED.code };
    }
    const result = await router.redeliver(stored.envelope, request.consumer);
    progress.delivered = result;
    if (result.status === 'DELIVERED' || result.status === 'ALREADY_APPLIED') {
      const readers = (byType.get(stored.envelope.event_type) ?? [])
        .filter((c) => c.versions.includes(stored.envelope.event_version))
        .map((c) => c.name);
      // re-review m-b: only when the requested consumer reads the version (so `readers` is never
      // empty): an ALREADY_APPLIED of a version it no longer reads says nothing about the others
      if (readers.includes(request.consumer)) {
        // G-OPS-004-7: the record also stands for the AI worker's half, so that half must be done too
        const every = [
          ...readers,
          ...options.remoteDeliveries
            .filter((d) => d.eventType === stored.envelope.event_type)
            .map((d) => d.name),
        ];
        await database.transaction(async (tx) => {
          const processed = await readProcessedEvents(tx, {
            consumers: every,
            eventIds: [request.eventId],
          });
          if (every.every((name) => processed.has(`${name}|${request.eventId}`))) {
            await resolveJobFailure(tx, EVENT_REDISPATCH_JOB_NAME, request.eventId);
          }
        });
      }
    }
    return result;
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
      const progress: Progress = { correlationId: null, delivered: null };
      let result: RedeliveryResult;
      try {
        result = await decide(request, progress);
      } catch (error) {
        const fields = {
          redelivery_id: request.id,
          event_id: request.eventId,
          consumer: request.consumer,
          ...(isAppError(error)
            ? { error_code: error.code }
            : { error_name: error instanceof Error ? error.name : 'unknown' }),
        };
        if (isTransient(error)) {
          // stays REQUESTED, taken again on the next run; a delivery already made then reads
          // ALREADY_APPLIED and the expiry-record step runs again (D-7)
          totals.errors += 1;
          logger.warn('event redelivery request failed', fields);
          return;
        }
        if (progress.delivered !== null) {
          // re-review m-c: the delivery happened; a later deterministic failure (the expiry-record
          // step) never relabels it. The expiry record stays as it was
          result = progress.delivered;
          logger.warn('event redelivery expiry-record step failed', fields);
        } else if (isAppError(error)) {
          // re-review m-a: a deterministic failure would repeat on every run: finished FAILED
          result = { status: 'FAILED', code: error.code };
        } else {
          // review m-1: a programming or data error (a malformed stored row) before delivery
          result = { status: 'REFUSED', code: EVENT_REDELIVERY_UNREADABLE.code };
          logger.warn('event redelivery request unreadable', fields);
        }
      }
      const { correlationId } = progress;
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
