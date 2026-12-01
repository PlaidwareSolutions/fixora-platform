import { recordAuditEvent } from '@fixora/platform-audit';
import type { Database, Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import {
  EVENT_REDELIVERY_EVENT_NOT_FOUND,
  EVENT_REDELIVERY_EXPIRED,
  EVENT_REDELIVERY_NOT_FOUND,
  EVENT_REDELIVERY_NOT_PUBLISHED,
  EVENT_REDELIVERY_PENDING,
  type EventRedelivery,
  type MarkerWindow,
  readEventRedelivery,
  requestEventRedelivery,
} from '@fixora/platform-outbox';

/**
 * The operator's audited event re-delivery, API side (G-PLAT-EVT-REDELIVER-1, plan decisions D-1,
 * D-3, D-6, D-8). The request runs in the route's request transaction (an idempotent route): the
 * D-3 checks and the insert of `@fixora/platform-outbox`, then the audit row
 * `event.redelivery.request` naming the operator, the request, the event, the consumer and the
 * reason, so the request and its audit row commit together or not at all. The API holds no consumer
 * registry and no queue publisher: it records the request; the worker's `event-redelivery` job
 * delivers it to that consumer only and writes the outcome (D-4, D-5). The read runs in its own
 * transaction on the request pool and writes `event.redelivery.read` before the answer leaves, as
 * FIX-PLAT-009's reads do. Authorization happened before, in the pipeline. Nothing here resolves a
 * failure record: that is the worker's, after the outcome is known.
 */

export const EVENT_REDELIVERY_REQUEST_ACTION = 'event.redelivery.request';
export const EVENT_REDELIVERY_READ_ACTION = 'event.redelivery.read';
/** The audit resource type of a request. */
export const EVENT_REDELIVERY_RESOURCE_TYPE = 'event_redelivery';

export interface EventRedeliveryDto {
  readonly redelivery_id: string;
  readonly event_id: string;
  readonly consumer: string;
  readonly requested_by_user_id: string;
  readonly requested_at: string;
  readonly status: EventRedelivery['status'];
  readonly outcome_code: string | null;
  readonly completed_at: string | null;
}

export interface EventRedeliveryRequestBody {
  readonly eventId: string;
  readonly consumer: string;
  readonly reason: string;
}

export interface EventRedeliveries {
  /** D-1, D-3: records the request and its audit row in the route's transaction. */
  request(
    tx: Transaction,
    operatorUserId: string,
    body: EventRedeliveryRequestBody,
  ): Promise<EventRedeliveryDto>;
  /** D-8: one request and its outcome, audited. */
  read(viewerUserId: string, redeliveryId: string): Promise<EventRedeliveryDto>;
}

export function redeliveryDto(row: EventRedelivery): EventRedeliveryDto {
  return Object.freeze({
    redelivery_id: row.id,
    event_id: row.eventId,
    consumer: row.consumer,
    requested_by_user_id: row.requestedByUserId,
    requested_at: row.requestedAt.toISOString(),
    status: row.status,
    outcome_code: row.outcomeCode,
    completed_at: row.completedAt === null ? null : row.completedAt.toISOString(),
  });
}

export interface EventRedeliveriesOptions {
  readonly database: Pick<Database, 'transaction'>;
  /** The consumer marker window (`CONSUMER_MARKER_WINDOW`), or `null` while it is deferred (D-6). */
  readonly markerWindow: MarkerWindow | null;
  readonly clock?: () => Date;
}

export function createEventRedeliveries(options: EventRedeliveriesOptions): EventRedeliveries {
  const { database, markerWindow } = options;
  const clock = options.clock ?? (() => new Date());
  return Object.freeze({
    async request(tx: Transaction, operatorUserId: string, body: EventRedeliveryRequestBody) {
      const result = await requestEventRedelivery(tx, {
        eventId: body.eventId,
        consumer: body.consumer,
        requestedByUserId: operatorUserId,
        now: clock(),
        markerWindow,
      });
      switch (result.outcome) {
        case 'event-not-found':
          throw new AppError(EVENT_REDELIVERY_EVENT_NOT_FOUND);
        case 'not-published':
          throw new AppError(EVENT_REDELIVERY_NOT_PUBLISHED);
        case 'expired':
          throw new AppError(EVENT_REDELIVERY_EXPIRED);
        case 'pending':
          throw new AppError(EVENT_REDELIVERY_PENDING);
        case 'requested':
          break;
      }
      const redelivery = result.redelivery;
      await recordAuditEvent(tx, {
        actor: { type: 'user', id: operatorUserId },
        action: EVENT_REDELIVERY_REQUEST_ACTION,
        resource: { type: EVENT_REDELIVERY_RESOURCE_TYPE, id: redelivery.id },
        reason: body.reason,
        after: {
          event_id: redelivery.eventId,
          consumer: redelivery.consumer,
          status: redelivery.status,
        },
      });
      return redeliveryDto(redelivery);
    },
    read: (viewerUserId: string, redeliveryId: string) =>
      database.transaction(async (tx) => {
        const redelivery = await readEventRedelivery(tx, redeliveryId);
        if (redelivery === null) throw new AppError(EVENT_REDELIVERY_NOT_FOUND);
        await recordAuditEvent(tx, {
          actor: { type: 'user', id: viewerUserId },
          action: EVENT_REDELIVERY_READ_ACTION,
          resource: { type: EVENT_REDELIVERY_RESOURCE_TYPE, id: redelivery.id },
          after: { status: redelivery.status },
        });
        return redeliveryDto(redelivery);
      }),
  });
}
