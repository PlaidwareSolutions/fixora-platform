import { randomUUID } from 'node:crypto';

import type { EventEnvelope } from '@fixora/event-types';
import type { Database, Transaction } from '@fixora/platform-database';
import { AppError, isAppError } from '@fixora/platform-errors';
import { type EventContracts, validateEvent } from '@fixora/platform-events';
import {
  EVENT_CONSUMER_FOLLOW_UP_FAILED,
  type EventConsumer,
  consumerOperation,
  deliverEvent,
  isEventProcessed,
} from '@fixora/platform-idempotency';
import {
  type Logger,
  type Telemetry,
  continueCorrelation,
  defineCounter,
  defineHistogram,
  runWithContext,
} from '@fixora/platform-observability';
import {
  EVENT_REDELIVERY_CONSUMER_UNKNOWN,
  isJobFailureOpenWith,
  recordJobFailure,
  resolveJobFailure,
} from '@fixora/platform-outbox';
import { EVENT_CONSUMER_TIMEOUT, EVENT_DISPATCH_JOB, type EventJob } from '@fixora/platform-queues';
import { isRecord } from '@fixora/shared-types';

import { type KeepOutBefore, isKeptOut } from './redispatch.js';

/**
 * The consumer runner's router (FIX-ID-004 decisions D8 and D15): what an `event.dispatch` job means.
 * The BullMQ side (attempts, back-off, timeout, stalls) is `createEventJobWorker` of
 * `@fixora/platform-queues`; this module gives it `process` and `onExhausted`.
 *
 * For each job: the envelope is validated against the loaded contracts (registered type and
 * version, payload schema, ADR-0012 actor; ADR-0011 E1). A job that is not a valid dispatched
 * envelope (a forged job, a contract no longer registered) is recorded at once in
 * `platform.job_failures` (`event-router`, `EVENT_CONTRACT_VIOLATION`) and never applied or retried.
 * Then for each consumer registered for the type: a version it does not list counts
 * `events.consumer.unknown_versions` and is recorded, never applied; otherwise the consumer runs in
 * a transaction of its own, under the event's correlation with the event as causation
 * (`continueCorrelation`), with `SET LOCAL` statement and lock timeouts at the job bound, through
 * `consumeOnce`. A consumer that writes a file declares a step around that transaction
 * (`EventConsumer.around`, G-PROD-004-1), so the file store is never called with a transaction open; it
 * runs in the same attempt and fails like one. One consumer's failure retries the whole job (consumers already applied answer
 * `duplicate`); the last attempt's failures are recorded per consumer (`event-consumer:<name>`,
 * the event id, the error's stable code) and a later success resolves them. A type no consumer
 * handles completes with no effect. One log line per consumer and job: `consumer`, `event_type`,
 * `event_id`, `correlation_id`, `causation_id`, `outcome`, `error_code`; never the payload.
 *
 * G-PLAT-EVT-REDELIVER-1 (plan D-4, D-5): `redeliver(envelope, consumer)` runs ONE named consumer on
 * a stored envelope through the same path (`runConsumer`: timeouts, correlation, `consumeOnce`) and
 * no other consumer, for the operator's redelivery job, bounded by the job bound
 * (`EVENT_CONSUMER_TIMEOUT`). It answers the request's outcome: REFUSED when the worker has no such
 * consumer for the type (`EVENT_REDELIVERY_CONSUMER_UNKNOWN`), when the stored envelope fails the
 * loaded contracts, or when the consumer does not read the version and has not applied the event
 * (`EVENT_CONTRACT_VIOLATION`; the record stays open); DELIVERED or ALREADY_APPLIED, each resolving
 * the consumer's record; or FAILED with the error's code, recorded (opened or reopened) at attempt 1
 * and the marker re-checked, as on exhaustion. It never publishes.
 */

/** The outcome of one redelivery to one consumer (G-PLAT-EVT-REDELIVER-1 D-5). */
export type RedeliveryResult =
  | { readonly status: 'DELIVERED' | 'ALREADY_APPLIED' }
  | { readonly status: 'FAILED' | 'REFUSED'; readonly code: string };

export const EVENTS_CONSUMER_LAG = defineHistogram({
  name: 'events.consumer.lag',
  unit: 'ms',
  description: 'Time from an event being recorded to a consumer applying it (FIX-ID-004 D15)',
  labels: ['consumer'],
});
export const EVENTS_CONSUMER_FAILURES = defineCounter({
  name: 'events.consumer.failures',
  unit: '1',
  description: 'Failed consumer attempts, including the timeouts (FIX-ID-004 D15)',
  labels: ['consumer'],
});
export const EVENTS_CONSUMER_DUPLICATES = defineCounter({
  name: 'events.consumer.duplicates',
  unit: '1',
  description: 'Deliveries a consumer had already applied (consumeOnce duplicate; FIX-ID-004 D15)',
  labels: ['consumer'],
});
export const EVENTS_CONSUMER_UNKNOWN_VERSIONS = defineCounter({
  name: 'events.consumer.unknown_versions',
  unit: '1',
  description: 'Events of a version the consumer does not read (FIX-ID-004 D15)',
  labels: ['consumer'],
});

/** The job type of a forged or invalid job's failure record. */
export const EVENT_ROUTER_JOB_TYPE = 'event-router';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CONTRACT_VIOLATION = 'EVENT_CONTRACT_VIOLATION';
const OUTBOX_MATCH_SQL =
  'SELECT 1 FROM platform.outbox_events WHERE id = $1 AND event_type = $2 AND event_version = $3 AND aggregate_type = $4 AND aggregate_id = $5 AND payload_json = $6::jsonb';

export interface ConsumerRouterOptions {
  readonly database: Pick<Database, 'transaction'>;
  readonly contracts: EventContracts;
  readonly consumers: readonly EventConsumer[];
  readonly logger: Logger;
  readonly telemetry: Telemetry;
  /** The consumer transaction's statement and lock timeout, in milliseconds (the job bound). */
  readonly statementTimeoutMs: number;
  readonly clock?: () => Date;
  /** FIX-PLAT-011 (V-5): consumers not run for an event recorded before the fixture run's watermark. */
  readonly keepOutBefore?: KeepOutBefore;
}

export interface ConsumerRouter {
  process(job: EventJob): Promise<void>;
  onExhausted(job: EventJob, error: unknown): Promise<void>;
  /** G-PLAT-EVT-REDELIVER-1: delivers a stored envelope to the one named consumer only (D-5). */
  redeliver(event: EventEnvelope, consumerName: string): Promise<RedeliveryResult>;
  /** The consumer names by event type, for the start-up line. */
  readonly routes: Readonly<Record<string, readonly string[]>>;
}

const codeOf = (error: unknown): string => (isAppError(error) ? error.code : 'UNKNOWN');

/** `work` raced against `ms` (`EVENT_CONSUMER_TIMEOUT`), as the queue worker bounds an attempt. */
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

export function createConsumerRouter(options: ConsumerRouterOptions): ConsumerRouter {
  if (!isRecord(options) || !isRecord(options.database)) {
    throw new TypeError('createConsumerRouter: options.database must be a Database');
  }
  const names = new Map<string, EventConsumer>();
  const byType = new Map<string, EventConsumer[]>();
  for (const consumer of options.consumers) {
    if (names.has(consumer.name)) {
      throw new TypeError(`createConsumerRouter: consumer ${consumer.name} is registered twice`);
    }
    names.set(consumer.name, consumer);
    byType.set(consumer.eventType, [...(byType.get(consumer.eventType) ?? []), consumer]);
  }
  const { database, contracts, telemetry, statementTimeoutMs } = options;
  const logger = options.logger.child({ component: 'consumer-runner' });
  const clock = options.clock ?? (() => new Date());
  const lag = telemetry.histogram(EVENTS_CONSUMER_LAG);
  const failures = telemetry.counter(EVENTS_CONSUMER_FAILURES);
  const duplicates = telemetry.counter(EVENTS_CONSUMER_DUPLICATES);
  const unknownVersions = telemetry.counter(EVENTS_CONSUMER_UNKNOWN_VERSIONS);
  // the consumers whose last attempt of a job failed, for the exhaustion record
  const lastFailures = new Map<string, Map<string, unknown>>();

  const line = (
    level: 'info' | 'warn',
    consumer: string,
    event: EventEnvelope,
    outcome: string,
    errorCode?: string,
  ): void => {
    logger[level]('event consumer', {
      consumer,
      event_type: event.event_type,
      event_id: event.event_id,
      correlation_id: event.correlation_id,
      causation_id: event.event_id,
      outcome,
      ...(errorCode === undefined ? {} : { error_code: errorCode }),
    });
  };

  const record = (input: {
    readonly jobType: string;
    readonly jobId: string;
    readonly entityType: string | null;
    readonly entityId: string | null;
    readonly code: string;
    readonly attempt: number;
    readonly correlationId: string;
    readonly keepCode?: string;
  }): Promise<string> =>
    database.transaction((tx) =>
      recordJobFailure(tx, {
        jobType: input.jobType,
        jobId: input.jobId,
        entityType: input.entityType,
        entityId: input.entityId,
        code: input.code,
        attemptCount: input.attempt,
        failedAt: clock(),
        correlationId: input.correlationId,
        ...(input.keepCode === undefined ? {} : { keepCode: input.keepCode }),
      }),
    );

  const resolveFailure = async (consumer: string, event: EventEnvelope): Promise<void> => {
    await database.transaction((tx) =>
      resolveJobFailure(tx, consumerOperation(consumer), event.event_id),
    );
  };

  /**
   * Records the exhausted failure, then re-checks the marker: an abandoned (timed-out) attempt may
   * commit late, before or after this record. Its own resolve covers the later commit; this re-check
   * covers the earlier one, so a consumer that did apply never keeps an open row. A failure after the
   * apply (`EVENT_CONSUMER_FOLLOW_UP_FAILED`) keeps it: the marker says nothing about that work.
   * That holds for every later failure too, whatever its code (a time limit, the database): the record
   * keeps the follow-up code, and only a delivery that ends well closes it.
   */
  const recordExhausted = async (
    consumer: string,
    event: EventEnvelope,
    code: string,
    attempt: number,
  ): Promise<void> => {
    const recorded = await recordConsumer(consumer, event, code, attempt);
    if (recorded === EVENT_CONSUMER_FOLLOW_UP_FAILED.code) return;
    const applied = await database.transaction((tx) => isEventProcessed(tx, { consumer, event }));
    if (applied) await resolveFailure(consumer, event);
  };

  const recordConsumer = (
    consumer: string,
    event: EventEnvelope,
    code: string,
    attempt: number,
  ): Promise<string> =>
    record({
      jobType: consumerOperation(consumer),
      jobId: event.event_id,
      entityType: event.aggregate_type,
      entityId: event.aggregate_id,
      code,
      attempt,
      correlationId: event.correlation_id,
      keepCode: EVENT_CONSUMER_FOLLOW_UP_FAILED.code,
    });

  /**
   * One read-only lookup (review B): a row of `platform.outbox_events` with the same id, type,
   * version, aggregate and payload. `payload_json` is jsonb, so the comparison is semantic (key
   * order and number formatting do not matter), which is what the dispatcher's JSON round trip needs.
   */
  const isRecordedEvent = (event: EventEnvelope): Promise<boolean> =>
    database.transaction(async (tx) => {
      const result = await tx.query(OUTBOX_MATCH_SQL, [
        event.event_id,
        event.event_type,
        event.event_version,
        event.aggregate_type,
        event.aggregate_id,
        JSON.stringify(event.payload),
      ]);
      return result.rows.length > 0;
    });

  /** The envelope of a job, or `undefined` after recording why it is not one. */
  async function envelopeOf(job: EventJob): Promise<EventEnvelope | undefined> {
    const validated =
      job.name === EVENT_DISPATCH_JOB ? validateEvent(contracts, job.data) : undefined;
    let reason: string | undefined;
    if (validated?.ok === true) {
      // Redis is non-authoritative: a well-formed job is applied only if the outbox holds the event
      if (await isRecordedEvent(validated.event)) return validated.event;
      reason = 'no matching outbox row';
    }
    const data = isRecord(job.data) ? job.data : {};
    const correlation =
      typeof data.correlation_id === 'string' && UUID.test(data.correlation_id)
        ? data.correlation_id
        : randomUUID();
    logger.warn('event job refused', {
      job_id: job.id,
      job_name: job.name,
      outcome: 'failed',
      error_code: CONTRACT_VIOLATION,
      issues:
        reason ??
        (validated === undefined
          ? 'not an event.dispatch job'
          : validated.ok
            ? ''
            : validated.issues.map((i) => i.code).join(',')),
    });
    await record({
      jobType: EVENT_ROUTER_JOB_TYPE,
      jobId: job.id === '' ? randomUUID() : job.id,
      entityType: null,
      entityId: null,
      code: CONTRACT_VIOLATION,
      attempt: job.attempt,
      correlationId: correlation,
    });
    return undefined;
  }

  /** A consumer's transaction, with the job bound as its statement and lock timeouts. */
  const boundedTransaction = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    database.transaction(async (tx) => {
      // F-4: an abandoned attempt's transaction ends on its own instead of holding its marker row
      await tx.query(
        "SELECT set_config('statement_timeout', $1, true), set_config('lock_timeout', $1, true)",
        [`${String(statementTimeoutMs)}ms`],
      );
      return work(tx);
    });

  /** Runs one consumer under `consumeOnce`; resolves its failure record on either outcome. */
  async function runConsumer(
    consumer: EventConsumer,
    event: EventEnvelope,
  ): Promise<'applied' | 'duplicate'> {
    const context = continueCorrelation(
      { correlation_id: event.correlation_id },
      { causation_id: event.event_id },
    );
    const outcome = await runWithContext(context, () =>
      deliverEvent(boundedTransaction, consumer, event),
    );
    if (outcome.outcome === 'duplicate') {
      duplicates.add(1, { consumer: consumer.name });
      line('info', consumer.name, event, 'duplicate');
      await resolveFailure(consumer.name, event);
      return 'duplicate';
    }
    lag.record(Math.max(clock().getTime() - Date.parse(event.recorded_at), 0), {
      consumer: consumer.name,
    });
    line('info', consumer.name, event, outcome.result);
    // a replayed parked job resolves its row on the first delivery, not only on a later attempt
    await resolveFailure(consumer.name, event);
    return 'applied';
  }

  return Object.freeze({
    routes: Object.freeze(
      Object.fromEntries(
        [...byType.entries()].map(([type, list]) => [type, Object.freeze(list.map((c) => c.name))]),
      ),
    ),
    async process(job: EventJob) {
      const event = await envelopeOf(job);
      if (event === undefined) return;
      const consumers = byType.get(event.event_type) ?? [];
      if (consumers.length === 0) {
        logger.debug('event with no consumer', {
          event_type: event.event_type,
          event_id: event.event_id,
          outcome: 'skipped',
        });
        return;
      }
      const failed = new Map<string, unknown>();
      for (const consumer of consumers) {
        if (!consumer.versions.includes(event.event_version)) {
          unknownVersions.add(1, { consumer: consumer.name });
          line('warn', consumer.name, event, 'failed', CONTRACT_VIOLATION);
          await recordConsumer(consumer.name, event, CONTRACT_VIOLATION, job.attempt);
          continue;
        }
        if (isKeptOut(options.keepOutBefore, consumer.name, event.recorded_at)) {
          line('info', consumer.name, event, 'skipped');
          continue;
        }
        try {
          await runConsumer(consumer, event);
        } catch (error) {
          failures.add(1, { consumer: consumer.name });
          line('warn', consumer.name, event, 'failed', codeOf(error));
          failed.set(consumer.name, error);
        }
      }
      if (failed.size === 0) {
        lastFailures.delete(job.id);
        return;
      }
      lastFailures.set(job.id, failed);
      throw [...failed.values()][0];
    },
    async redeliver(event: EventEnvelope, consumerName: string): Promise<RedeliveryResult> {
      const consumer = names.get(consumerName);
      if (consumer?.eventType !== event.event_type) {
        line('warn', consumerName, event, 'refused', EVENT_REDELIVERY_CONSUMER_UNKNOWN.code);
        return Object.freeze({
          status: 'REFUSED',
          code: EVENT_REDELIVERY_CONSUMER_UNKNOWN.code,
        });
      }
      // review m-3: the stored envelope is checked against the loaded contracts, as `process` does
      const validated = validateEvent(contracts, event);
      if (!validated.ok) {
        line('warn', consumer.name, event, 'refused', CONTRACT_VIOLATION);
        return Object.freeze({ status: 'REFUSED', code: CONTRACT_VIOLATION });
      }
      if (!consumer.versions.includes(event.event_version)) {
        // review m-2: an event the consumer already applied stays applied, and its record resolves
        // (not while work after the apply is still to be done: this worker cannot do it)
        const applied = await database.transaction(
          async (tx) =>
            (await isEventProcessed(tx, { consumer: consumer.name, event })) &&
            !(await isJobFailureOpenWith(
              tx,
              consumerOperation(consumer.name),
              event.event_id,
              EVENT_CONSUMER_FOLLOW_UP_FAILED.code,
            )),
        );
        if (applied) {
          await resolveFailure(consumer.name, event);
          line('info', consumer.name, event, 'duplicate');
          return Object.freeze({ status: 'ALREADY_APPLIED' });
        }
        unknownVersions.add(1, { consumer: consumer.name });
        line('warn', consumer.name, event, 'failed', CONTRACT_VIOLATION);
        await recordExhausted(consumer.name, event, CONTRACT_VIOLATION, 1);
        return Object.freeze({ status: 'REFUSED', code: CONTRACT_VIOLATION });
      }
      try {
        // review M-2: bounded like a queued attempt (the job bound); an abandoned attempt ends on
        // its own at the same statement timeout and, if it commits late, resolves its own record
        const outcome = await withTimeout(runConsumer(consumer, event), statementTimeoutMs);
        return Object.freeze({ status: outcome === 'applied' ? 'DELIVERED' : 'ALREADY_APPLIED' });
      } catch (error) {
        failures.add(1, { consumer: consumer.name });
        const code = codeOf(error);
        line('warn', consumer.name, event, 'failed', code);
        // recorded (opened or reopened), then the marker re-checked as on exhaustion
        await recordExhausted(consumer.name, event, code, 1);
        return Object.freeze({ status: 'FAILED', code });
      }
    },
    async onExhausted(job: EventJob, error: unknown) {
      const known = lastFailures.get(job.id);
      lastFailures.delete(job.id);
      // the same gate as `process`: a forged or invalid job is recorded as such, never per consumer
      const event = await envelopeOf(job);
      if (event === undefined) return;
      const timedOut = isAppError(error) && error.code === EVENT_CONSUMER_TIMEOUT.code;
      if (known !== undefined && !timedOut) {
        for (const [consumer, cause] of known) {
          await recordExhausted(consumer, event, codeOf(cause), job.attempt);
        }
        return;
      }
      // BullMQ's stall limit or the final attempt's timeout (the earlier attempt's cause is stale):
      // record the consumers not yet applied, under this error's code
      for (const consumer of byType.get(event.event_type) ?? []) {
        if (!consumer.versions.includes(event.event_version)) continue;
        const applied = await database.transaction((tx) =>
          isEventProcessed(tx, { consumer: consumer.name, event }),
        );
        if (!applied) {
          failures.add(1, { consumer: consumer.name });
          line('warn', consumer.name, event, 'failed', codeOf(error));
          await recordExhausted(consumer.name, event, codeOf(error), job.attempt);
        } else if (codeOf(known?.get(consumer.name)) === EVENT_CONSUMER_FOLLOW_UP_FAILED.code) {
          // an earlier attempt applied the event and left work undone, and this one ran out of time
          failures.add(1, { consumer: consumer.name });
          line('warn', consumer.name, event, 'failed', EVENT_CONSUMER_FOLLOW_UP_FAILED.code);
          await recordConsumer(
            consumer.name,
            event,
            EVENT_CONSUMER_FOLLOW_UP_FAILED.code,
            job.attempt,
          );
        }
      }
    },
  });
}
