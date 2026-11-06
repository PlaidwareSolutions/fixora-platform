import type { EventEnvelope } from '@fixora/event-types';
import type { Transaction } from '@fixora/platform-database';
import { type EventContracts, validateEvent } from '@fixora/platform-events';
import type { Logger } from '@fixora/platform-observability';
import { recordJobFailure } from '@fixora/platform-outbox';
import { EVENT_DISPATCH_JOB, type EventJob } from '@fixora/platform-queues';
import { isRecord } from '@fixora/shared-types';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CONTRACT_VIOLATION = 'EVENT_CONTRACT_VIOLATION';
const OUTBOX_MATCH_SQL =
  'SELECT 1 FROM platform.outbox_events WHERE id = $1 AND event_type = $2 AND event_version = $3 AND aggregate_type = $4 AND aggregate_id = $5 AND payload_json = $6::jsonb';

export interface EventJobReaderOptions {
  readonly database: { transaction<T>(work: (tx: Transaction) => Promise<T>): Promise<T> };
  readonly contracts: EventContracts;
  readonly logger: Logger;
  readonly clock: () => Date;
  /** The one machine event type this reader accepts (`fixora.diagnosis_ai.media_uploaded`). */
  readonly eventType: string;
  /** The `job_type` of a job that is not a valid delivery of that event. */
  readonly routerJobType: string;
  /** The closed words of the refusal log line (`media job refused`). */
  readonly refusedMessage: string;
  /** The closed words logged when the dispatch is valid but another event (`not a media_uploaded event`). */
  readonly wrongEventIssue: string;
}

/**
 * The first step of every event job of the AI worker (FIX-DIAG-006 plan D-2, shared with FIX-DIAG-007
 * D-1): the envelope is validated against the registered contract and must match the outbox row
 * (Redis is non-authoritative). Anything else is recorded once in `platform.job_failures` under the
 * router job type with `EVENT_CONTRACT_VIOLATION`, logged with closed values only, and never applied
 * or retried (`undefined`).
 */
export function createEventJobReader(
  options: EventJobReaderOptions,
): (job: EventJob) => Promise<EventEnvelope | undefined> {
  const { database, contracts, clock, eventType } = options;
  return async function read(job: EventJob): Promise<EventEnvelope | undefined> {
    const validated =
      job.name === EVENT_DISPATCH_JOB ? validateEvent(contracts, job.data) : undefined;
    let reason: string | undefined;
    if (validated?.ok === true && validated.event.event_type === eventType) {
      const event = validated.event;
      const found = await database.transaction((tx) =>
        tx.query(OUTBOX_MATCH_SQL, [
          event.event_id,
          event.event_type,
          event.event_version,
          event.aggregate_type,
          event.aggregate_id,
          JSON.stringify(event.payload),
        ]),
      );
      if (found.rows.length > 0) return event;
      reason = 'no matching outbox row';
    }
    const data = isRecord(job.data) ? job.data : {};
    const correlation =
      typeof data.correlation_id === 'string' && UUID.test(data.correlation_id)
        ? data.correlation_id
        : crypto.randomUUID();
    options.logger.warn(options.refusedMessage, {
      job_id: job.id,
      outcome: 'failed',
      error_code: CONTRACT_VIOLATION,
      issues:
        reason ??
        (validated === undefined
          ? 'not an event.dispatch job'
          : validated.ok
            ? options.wrongEventIssue
            : validated.issues.map((i) => i.code).join(',')),
    });
    await database.transaction((tx) =>
      recordJobFailure(tx, {
        jobType: options.routerJobType,
        jobId: job.id === '' ? crypto.randomUUID() : job.id,
        entityType: null,
        entityId: null,
        code: CONTRACT_VIOLATION,
        attemptCount: job.attempt,
        failedAt: clock(),
        correlationId: correlation,
      }),
    );
    return undefined;
  };
}
