import {
  createEquipmentFactConsumer,
  createServiceHistoryConsumers,
} from '@fixora/domain-home-intelligence/application';
import type { Database } from '@fixora/platform-database';
import { isAppError } from '@fixora/platform-errors';
import { type EventConsumer, consumeOnce } from '@fixora/platform-idempotency';
import { type Logger, NOOP_TELEMETRY, runWithContext } from '@fixora/platform-observability';
import {
  EVENT_REDELIVERY_CONSUMER_UNKNOWN,
  EVENT_REDELIVERY_EVENT_NOT_FOUND,
  type EventRedeliveryOutcome,
  type Outbox,
  completeEventRedelivery,
  readPendingEventRedeliveries,
  readPublishedEvent,
  recordJobFailure,
  resolveJobFailure,
} from '@fixora/platform-outbox';

type Envelope = Parameters<EventConsumer['handle']>[1];

/**
 * FIX-VS-008 Part 2a (plan P2a-3 to P2a-5), test-only: the Home Intelligence learning consumers of
 * `fixora-worker` (the same six, from the domain's own factories, as `apps/worker/src/bootstrap.ts`
 * composes them), delivered in process because the browser run has no worker and no Redis.
 *
 * What stands in for the worker's runner, and only that: a failed delivery is tried `ATTEMPTS` times
 * without a pause, then recorded in `platform.job_failures` with the runner's own job type, id and
 * code, and never fails the event's publication or another consumer; `runRedeliveries` answers the
 * operator's pending requests as the `event-redelivery` job does. Both write through the platform's
 * own functions. The real runner and job are proved in CI (`vs-008-twin-learning`, test 4).
 *
 * `refuse` is the forced failure: the named consumer does its real work and then throws, so its
 * transaction rolls back as a real fault's would. No production code can be told to fail.
 */
export const HOME_LEARNING_ATTEMPTS = 3;

const jobType = (consumer: string): string => `event-consumer:${consumer}`;
const codeOf = (error: unknown): string => (isAppError(error) ? error.code : 'UNKNOWN');

export interface HomeLearning {
  /** All six on or off, and the one consumer that refuses (none by default). */
  configure(options: { readonly on: boolean; readonly refuse?: string }): boolean;
  /** One published event to every learning consumer that reads it; never throws for a consumer. */
  deliver(event: Envelope): Promise<void>;
  /** One run over the operator's pending redelivery requests; each request's outcome. */
  runRedeliveries(): Promise<readonly EventRedeliveryOutcome[]>;
}

export function createHomeLearning(options: {
  readonly database: Database;
  readonly outbox: Outbox;
  readonly logger: Logger;
}): HomeLearning {
  const { database, outbox, logger } = options;
  const consumers: readonly EventConsumer[] = [
    ...createServiceHistoryConsumers(),
    createEquipmentFactConsumer({ outbox, logger, telemetry: NOOP_TELEMETRY }),
  ];
  let on = false;
  let refused: string | undefined;

  const readers = (event: Envelope): readonly EventConsumer[] =>
    consumers.filter(
      (c) => c.eventType === event.event_type && c.versions.includes(event.event_version),
    );

  /**
   * One attempt, as the runner makes it: under the event's correlation, caused by the event; a
   * success closes the consumer's open failure record.
   */
  const attempt = (consumer: EventConsumer, event: Envelope) =>
    runWithContext({ correlation_id: event.correlation_id, causation_id: event.event_id }, () =>
      database.transaction(async (tx) => {
        const outcome = await consumeOnce(tx, { consumer: consumer.name, event }, async (inner) => {
          const effect = await consumer.handle(inner, event);
          if (refused === consumer.name) throw new Error('e2e: the forced projection failure');
          return effect;
        });
        await resolveJobFailure(tx, jobType(consumer.name), event.event_id);
        return outcome;
      }),
    );

  const record = (consumer: EventConsumer, event: Envelope, error: unknown, attempts: number) =>
    database.transaction((tx) =>
      recordJobFailure(tx, {
        jobType: jobType(consumer.name),
        jobId: event.event_id,
        entityType: event.aggregate_type,
        entityId: event.aggregate_id,
        code: codeOf(error),
        attemptCount: attempts,
        failedAt: new Date(),
        correlationId: event.correlation_id,
      }),
    );

  return {
    configure(next) {
      if (next.refuse !== undefined && !consumers.some((c) => c.name === next.refuse)) return false;
      on = next.on;
      refused = next.refuse;
      return true;
    },
    async deliver(event) {
      if (!on) return;
      for (const consumer of readers(event)) {
        for (let n = 1; ; n += 1) {
          try {
            await attempt(consumer, event);
            break;
          } catch (error) {
            if (n < HOME_LEARNING_ATTEMPTS) continue;
            await record(consumer, event, error, n);
            break;
          }
        }
      }
    },
    async runRedeliveries() {
      const outcomes: EventRedeliveryOutcome[] = [];
      const pending = await database.transaction((tx) =>
        readPendingEventRedeliveries(tx, { limit: 20 }),
      );
      for (const request of pending) {
        const stored = await database.transaction((tx) => readPublishedEvent(tx, request.eventId));
        const consumer =
          stored === null
            ? undefined
            : readers(stored.envelope).find((c) => c.name === request.consumer);
        let status: EventRedeliveryOutcome;
        let outcomeCode: string | null = null;
        if (stored === null || consumer === undefined) {
          status = 'REFUSED';
          outcomeCode = (
            stored === null ? EVENT_REDELIVERY_EVENT_NOT_FOUND : EVENT_REDELIVERY_CONSUMER_UNKNOWN
          ).code;
        } else {
          try {
            const outcome = await attempt(consumer, stored.envelope);
            status = outcome.outcome === 'applied' ? 'DELIVERED' : 'ALREADY_APPLIED';
          } catch (error) {
            status = 'FAILED';
            outcomeCode = codeOf(error);
            await record(consumer, stored.envelope, error, 1);
          }
        }
        await database.transaction((tx) =>
          completeEventRedelivery(tx, {
            redeliveryId: request.id,
            status,
            outcomeCode,
            completedAt: new Date(),
          }),
        );
        outcomes.push(status);
      }
      return outcomes;
    },
  };
}
