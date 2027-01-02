import type { Database } from '@fixora/platform-database';
import { isAppError } from '@fixora/platform-errors';
import {
  type EventConsumer,
  consumerOperation,
  readProcessedEvents,
} from '@fixora/platform-idempotency';
import {
  type Logger,
  type Telemetry,
  defineCounter,
  describeError,
} from '@fixora/platform-observability';
import {
  type WatchedEvent,
  type WatchedEventsPosition,
  readEverParked,
  readOpenJobFailureKeys,
  readWatchedEvents,
  recordJobFailure,
  settleRedispatch,
} from '@fixora/platform-outbox';
import {
  DEFAULT_EVENT_QUEUE,
  EVENT_JOB_STALLED,
  EVENT_REDISPATCH_EXPIRED,
  type EventQueuePublisher,
  type FailedQueueJob,
  type QueueName,
} from '@fixora/platform-queues';
import type { JobRunContext, JobRunResult, ScheduledJob } from '@fixora/platform-scheduler';
import { isRecord } from '@fixora/shared-types';

/**
 * The redispatch sweep (FIX-EVT-003B; closes open limitation N of FIX-ID-004 plan section 1.11).
 * PostgreSQL decides what is delivered; Redis only carries jobs. A published outbox row is
 * *watched* until the sweep marks it settled (`redispatch_settled_at`, migration 0022). For each
 * watched row the sweep finds the registered consumers that read its version and have neither a
 * marker (`consumeOnce` applied it) nor an open failure record (the retry path or an operator owns
 * it): those are the consumers still owed the event. If none is owed, the row is settled. If some
 * are owed and Redis no longer holds the job (`hasJob`), the stored envelope is published again
 * through the normal path with the event id as the job id, so the consumers apply it under
 * `consumeOnce`; a job that is still in Redis (waiting, delayed, active, or retained) is left alone.
 * One that **ended as failed** there is never delivered again. The worker that had it writes the
 * failure record; where that did not happen within `SET_ASIDE_GRACE_MS`, the sweep writes it for each
 * consumer or delivery still owed, under the same key, so a late writer and a second sweep change
 * the one row.
 * An event may be routed to more than one queue (G-OPS-004-7: the two Diagnosis events go to the main
 * worker and to the AI worker). Each queue is judged alone: the AI worker's half is a
 * `RemoteDelivery`, done when its finished marker exists and owned while one of its failure records
 * is open. The job is looked up on, and sent again to, only the queue whose half is owed, so a lost
 * AI job comes back and a finished one is never sent again. The row is settled when no half is owed.
 * A row older than the redelivery cutoff (the marker window less the redelivery horizon of
 * `assertRedeliveryHorizon`) is never redispatched: it is recorded in `platform.job_failures`
 * (`event-redispatch`, `EVENT_REDISPATCH_EXPIRED`) for an operator check and settled. Nothing is
 * logged or recorded but ids, names and codes: never a payload.
 */

/** The `job_type` of an expired-row record, and the scheduler job's name. */
export const EVENT_REDISPATCH_JOB_NAME = 'event-redispatch';

/** Engineering constants (D4): no worker variable, so no deployment change. */
export const EVENT_REDISPATCH_SETTINGS = Object.freeze({
  intervalMs: 60_000,
  runBoundMs: 30_000,
  pageSize: 200,
});

/** How long after its end a failed job's own worker has to write the record. */
export const SET_ASIDE_GRACE_MS = 60_000;

export const EVENTS_REDISPATCHED = defineCounter({
  name: 'events.redispatch.redispatched',
  unit: '1',
  description:
    'Consumer deliveries re-sent from the outbox after Redis lost the job (FIX-EVT-003B)',
  labels: ['consumer'],
});
export const EVENTS_REDISPATCH_EXPIRED = defineCounter({
  name: 'events.redispatch.expired',
  unit: '1',
  description:
    'Published rows past the redelivery cutoff recorded for an operator check (FIX-EVT-003B)',
  labels: [],
});

/**
 * A delivery another deployable makes from a queue of its own (G-OPS-004-7): what the sweep must know
 * of it. `name` is the consumer name of its finished marker; `failureJobTypes` are the job types of
 * the failure records that own it (the event id as the job id).
 */
export interface RemoteDelivery {
  readonly name: string;
  readonly eventType: string;
  readonly queue: QueueName;
  readonly failureJobTypes: readonly string[];
}

/** Who an event is owed to: a consumer of this worker, or another deployable's delivery. */
interface Reader {
  readonly name: string;
  readonly queue: QueueName;
  readonly failureJobTypes: readonly string[];
}

export interface RedispatchSettings {
  readonly intervalMs: number;
  readonly runBoundMs: number;
  /** Rows read per page, 1 to 1000. */
  readonly pageSize: number;
}

export interface RedispatchJobOptions {
  readonly database: Pick<Database, 'transaction'>;
  readonly publisher: Pick<
    EventQueuePublisher,
    'publish' | 'hasJob' | 'findFailedJob' | 'isAvailable'
  >;
  readonly consumers: readonly EventConsumer[];
  /** The deliveries other deployables make from their own queues (the AI worker's). */
  readonly remoteDeliveries: readonly RemoteDelivery[];
  readonly logger: Logger;
  readonly telemetry: Telemetry;
  readonly settings: RedispatchSettings;
  /**
   * The oldest age, in milliseconds, at which a row is still redispatched: the 30-day marker window
   * less the redelivery horizon (the worker computes it from the same settings
   * `assertRedeliveryHorizon` checks).
   */
  readonly maxAgeMs: number;
  readonly clock?: () => Date;
  /**
   * FIX-PLAT-011 (V-5 of FIX-VS-011): the consumers named here are not owed a row published before
   * the instant it was recorded, so the fixture composition never replays older history to them (a row nobody else
   * is owed is settled, as any finished row). Absent (every deployment but a fixture run), no
   * consumer is held back.
   */
  readonly keepOutBefore?: KeepOutBefore;
}

/**
 * FIX-PLAT-011 (V-5): consumers held back from every event recorded before an instant. The sweep
 * and the consumer router apply the same predicate (`isKeptOut`), so a row older than the run is
 * neither owed to these consumers nor run by them when its job is published for another consumer.
 */
export interface KeepOutBefore {
  readonly consumers: ReadonlySet<string>;
  readonly recordedBefore: Date;
}

export function isKeptOut(
  keepOut: KeepOutBefore | undefined,
  consumerName: string,
  recordedAt: string,
): boolean {
  return (
    keepOut !== undefined &&
    keepOut.consumers.has(consumerName) &&
    Date.parse(recordedAt) < keepOut.recordedBefore.getTime()
  );
}

const pair = (consumer: string, eventId: string): string => `${consumer}|${eventId}`;

export function createRedispatchJob(options: RedispatchJobOptions): ScheduledJob {
  if (!isRecord(options) || !isRecord(options.database) || !isRecord(options.publisher)) {
    throw new TypeError('createRedispatchJob: database and publisher are required');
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
      'createRedispatchJob: settings need a run bound below the interval and a page size from 1 to 1000',
    );
  }
  if (!Number.isSafeInteger(options.maxAgeMs) || options.maxAgeMs < 1) {
    throw new TypeError('createRedispatchJob: maxAgeMs must be a positive integer');
  }
  const { database, publisher, telemetry } = options;
  const logger = options.logger.child({ component: 'event-redispatch' });
  const clock = options.clock ?? (() => new Date());
  const redispatched = telemetry.counter(EVENTS_REDISPATCHED);
  const expiredCount = telemetry.counter(EVENTS_REDISPATCH_EXPIRED);
  const byType = new Map<string, EventConsumer[]>();
  for (const consumer of options.consumers) {
    byType.set(consumer.eventType, [...(byType.get(consumer.eventType) ?? []), consumer]);
  }
  const keepOut = options.keepOutBefore;
  const readers = (event: WatchedEvent): Reader[] => [
    ...(byType.get(event.envelope.event_type) ?? [])
      .filter(
        (c) =>
          c.versions.includes(event.envelope.event_version) &&
          !isKeptOut(keepOut, c.name, event.envelope.recorded_at),
      )
      .map((c) => ({
        name: c.name,
        queue: DEFAULT_EVENT_QUEUE,
        failureJobTypes: [consumerOperation(c.name)],
      })),
    ...options.remoteDeliveries.filter((d) => d.eventType === event.envelope.event_type),
  ];

  /** The record a failed job's own worker did not write, one for each reader still owed the event. */
  async function recordSetAside(
    event: WatchedEvent,
    owed: readonly Reader[],
    job: FailedQueueJob,
  ): Promise<void> {
    const { event_id, event_type, aggregate_type, aggregate_id, correlation_id } = event.envelope;
    const code = job.stalled ? EVENT_JOB_STALLED.code : 'UNKNOWN';
    await database.transaction(async (tx) => {
      for (const { failureJobTypes } of owed) {
        const [jobType] = failureJobTypes;
        if (jobType === undefined) continue;
        await recordJobFailure(tx, {
          jobType,
          jobId: event_id,
          entityType: aggregate_type,
          entityId: aggregate_id,
          code,
          attemptCount: job.attempts,
          failedAt: job.failedAt,
          correlationId: correlation_id,
        });
      }
    });
    logger.warn('a job that had ended without its record was recorded', {
      event_id,
      event_type,
      consumers: owed.map((c) => c.name),
      correlation_id,
      outcome: 'set_aside',
      error_code: code,
    });
  }

  async function run(context: JobRunContext): Promise<JobRunResult> {
    const totals = {
      scanned: 0,
      settled: 0,
      redispatched: 0,
      expired: 0,
      in_flight: 0,
      set_aside: 0,
    };
    const summary = (extra?: string) => ({
      ...totals,
      ...(extra === undefined ? {} : { stopped: extra }),
    });
    // Redis down: nothing is read, redispatched or marked; the next run retries (AC-06)
    if (!publisher.isAvailable()) {
      return { outcome: 'failed', summary: summary('redis_unavailable') };
    }
    const stop = (): boolean => context.signal.aborted || context.boundReached();
    let after: WatchedEventsPosition | undefined;
    try {
      while (!stop()) {
        const now = clock();
        const expiryBefore = now.getTime() - options.maxAgeMs;
        const page = await database.transaction((tx) =>
          readWatchedEvents(tx, {
            limit: settings.pageSize,
            ...(after === undefined ? {} : { after }),
          }),
        );
        if (page.length === 0) break;
        totals.scanned += page.length;
        const last = page[page.length - 1];
        if (last === undefined) break;
        after = { publishedAt: last.publishedAt, eventId: last.envelope.event_id };
        const ids = page.map((e) => e.envelope.event_id);
        const reading = page.flatMap((e) => readers(e));
        const names = [...new Set(reading.map((c) => c.name))];
        const recordedLongAgo = (event: WatchedEvent): boolean =>
          Date.parse(event.envelope.recorded_at) < expiryBefore;
        const [processed, owned, parkedBefore] = await database.transaction(async (tx) => [
          await readProcessedEvents(tx, { consumers: names, eventIds: ids }),
          await readOpenJobFailureKeys(tx, {
            jobTypes: [...new Set(reading.flatMap((c) => c.failureJobTypes))],
            jobIds: ids,
          }),
          await readEverParked(
            tx,
            page.filter(recordedLongAgo).map((e) => e.envelope.event_id),
          ),
        ]);
        // An event counts from its publication. One that was parked and restarted counts from when it
        // was recorded: a publish that timed out may have arrived long before this one (G-PROD-006-2)
        const isPastCutoff = (event: WatchedEvent): boolean =>
          event.publishedAt.getTime() < expiryBefore ||
          (recordedLongAgo(event) && parkedBefore.has(event.envelope.event_id));
        // who is still owed each event: reads the version, no marker, no open record
        const owedBy = (event: WatchedEvent): Reader[] =>
          readers(event).filter(
            (c) =>
              !processed.has(pair(c.name, event.envelope.event_id)) &&
              !c.failureJobTypes.some((type) => owned.has(`${type}|${event.envelope.event_id}`)),
          );
        const settle: string[] = [];
        const candidates: { event: WatchedEvent; owed: Reader[] }[] = [];
        const toRecord: { event: WatchedEvent; owed: Reader[] }[] = [];
        for (const event of page) {
          const owed = owedBy(event);
          if (owed.length === 0) settle.push(event.envelope.event_id);
          else if (isPastCutoff(event)) toRecord.push({ event, owed });
          else candidates.push({ event, owed });
        }
        // PostgreSQL decisions first, in one transaction: settle the finished rows and record the
        // rows past the cutoff for an operator (never redispatched), then settle those too
        await database.transaction(async (tx) => {
          for (const { event } of toRecord) {
            await recordJobFailure(tx, {
              jobType: EVENT_REDISPATCH_JOB_NAME,
              jobId: event.envelope.event_id,
              entityType: event.envelope.aggregate_type,
              entityId: event.envelope.aggregate_id,
              code: EVENT_REDISPATCH_EXPIRED.code,
              attemptCount: 1,
              failedAt: now,
              correlationId: event.envelope.correlation_id,
            });
          }
          totals.settled += await settleRedispatch(
            tx,
            [...settle, ...toRecord.map((r) => r.event.envelope.event_id)],
            now,
          );
        });
        for (const { event, owed } of toRecord) {
          totals.expired += 1;
          expiredCount.add(1);
          logger.warn('event past the redelivery cutoff recorded for an operator check', {
            event_id: event.envelope.event_id,
            event_type: event.envelope.event_type,
            consumers: owed.map((c) => c.name),
            correlation_id: event.envelope.correlation_id,
            outcome: 'expired',
            error_code: EVENT_REDISPATCH_EXPIRED.code,
          });
        }
        // then Redis, one queue at a time: a job that is gone is published again on the queue that
        // lost it; one that is there is left
        for (const { event, owed } of candidates) {
          if (stop()) return { outcome: 'interrupted', summary: summary('bound') };
          for (const queue of new Set(owed.map((c) => c.queue))) {
            if (await publisher.hasJob(event.envelope, queue)) {
              const failed = await publisher.findFailedJob(event.envelope, queue);
              if (
                failed !== undefined &&
                failed.failedAt.getTime() <= now.getTime() - SET_ASIDE_GRACE_MS
              ) {
                await recordSetAside(
                  event,
                  owed.filter((c) => c.queue === queue),
                  failed,
                );
                totals.set_aside += 1;
              } else totals.in_flight += 1;
              continue;
            }
            await publisher.publish(event.envelope, queue);
            for (const { name: consumer } of owed.filter((c) => c.queue === queue)) {
              totals.redispatched += 1;
              redispatched.add(1, { consumer });
              logger.info('event redispatched', {
                event_id: event.envelope.event_id,
                event_type: event.envelope.event_type,
                consumer,
                queue,
                correlation_id: event.envelope.correlation_id,
                outcome: 'redispatched',
              });
            }
          }
        }
        if (page.length < settings.pageSize) break;
      }
    } catch (error) {
      // a Redis or database failure: what was decided stays decided, nothing is re-marked, the
      // next run retries; the code only, never the message
      logger.warn('event redispatch run failed', describeError(error));
      return {
        outcome: 'failed',
        summary: summary(isAppError(error) ? error.code : 'UNKNOWN'),
      };
    }
    return { outcome: stop() ? 'interrupted' : 'succeeded', summary: summary() };
  }

  return Object.freeze({
    name: EVENT_REDISPATCH_JOB_NAME,
    intervalMs: settings.intervalMs,
    runBoundMs: settings.runBoundMs,
    run,
  });
}
