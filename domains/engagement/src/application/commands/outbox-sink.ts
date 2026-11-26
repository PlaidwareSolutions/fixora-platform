import type { AuditEventInput } from '@fixora/platform-audit';
import type { Transaction } from '@fixora/platform-database';
import type { Outbox, OutboxEventInput } from '@fixora/platform-outbox';
import { isRecord } from '@fixora/shared-types';

import type {
  NotificationRepository,
  ReviewRepository,
  SuppressionRepository,
} from '../../domain/aggregates/model.js';
import type { TransitionRecord } from '../../domain/state-machines/common.js';
import type {
  NeedsPersonFlag,
  TransitionContext,
  TransitionSink,
} from '../ports/transition-sink.js';
import {
  type EventContext,
  attemptFailedEvent,
  finalFailureEvent,
  notificationCreatedEvent,
  notificationDeliveredEvent,
  notificationSentEvent,
  reviewRequestedEvent,
  suppressionCreatedEvent,
} from './engagement-events.js';

/**
 * The transactional outbox writer of FIX-ENG-004 (plan decisions D-2, D-3, D-5): it replaces the
 * pending sink of FIX-ENG-002 (D-14). For every `TransitionRecord` a command hands over, it reads the
 * saved rows inside the caller's transaction (the `engagement` schema only, through this domain's
 * own repositories) and appends the event the record announces in that same transaction, so a
 * rolled-back command writes no event and a failing append rolls the state change back (a failure
 * here is never caught).
 *
 * The map from `(aggregate, operation)` to an event is the one table below. A record the table calls
 * `NO_EVENT` publishes nothing (specification section 9 names no event for it, and none is invented);
 * a record the table marks `UNDECIDED` is refused (`Review:submitReview` cannot succeed while
 * OD-ENG-001-01 is open, and the requirement that decides the form chooses its event); a record the
 * table does not list is a `TypeError`, so a new operation cannot ship without deciding its event.
 *
 * A flag for a person (an unmappable terminal answer, FIX-ENG-003 D-5) publishes no event: none is
 * catalogued. It is one audit row `engagement.notification.needs-person` with the attempt id and the
 * closed reason, the record the named engineer of the OD-W7-19 path reads (D-5).
 */

export interface SinkReaders {
  readonly notifications: Pick<NotificationRepository, 'loadNotification' | 'listDeliveryAttempts'>;
  readonly suppressions: Pick<SuppressionRepository, 'loadSuppression'>;
  readonly reviews: Pick<ReviewRepository, 'loadReview'>;
}

export const NO_EVENT = 'NO_EVENT';
export const UNDECIDED = 'UNDECIDED';

/** Every transition record the operations and commands produce, and the event it announces. */
export const EVENT_OF_RECORD: Readonly<Record<string, string>> = Object.freeze({
  'Notification:createNotification': 'NOTIFICATION_CREATED',
  // section 9 names no queued event
  'Notification:queueNotification': NO_EVENT,
  'Notification:dispatchNotification': 'NOTIFICATION_SENT',
  'Notification:recordDelivered': 'NOTIFICATION_DELIVERED',
  'Notification:recordDeliveryFailed': 'NOTIFICATION_FAILED',
  // the retry is announced when it is made (resendNotification)
  'Notification:scheduleRetry': NO_EVENT,
  'Notification:resendNotification': 'NOTIFICATION_SENT',
  'Notification:failNotification': 'NOTIFICATION_FAILED',
  'Notification:abandonRetry': 'NOTIFICATION_FAILED',
  'Suppression:createSuppression': 'SUPPRESSION_CREATED',
  'Review:requestReview': 'REVIEW_REQUESTED',
  // OD-ENG-001-01: no submission can exist; its event is decided with the form
  'Review:submitReview': UNDECIDED,
});

/** The audit action of a flag for a person (D-5). */
export const NEEDS_PERSON_ACTION = 'engagement.notification.needs-person';

const missing = (record: TransitionRecord, what: string): TypeError =>
  new TypeError(`${record.aggregate}:${record.operation}: the ${what} is not in the transaction`);

async function eventOf(
  readers: SinkReaders,
  tx: Transaction,
  record: TransitionRecord,
  context: EventContext,
): Promise<OutboxEventInput | undefined> {
  const key = `${record.aggregate}:${record.operation}`;
  const announced = EVENT_OF_RECORD[key];
  if (announced === undefined) {
    throw new TypeError(`the transition ${key} has no entry in the event table (FIX-ENG-004 D-2)`);
  }
  if (announced === NO_EVENT) return undefined;
  if (announced === UNDECIDED) {
    throw new TypeError(`the transition ${key} has no decided event (OD-ENG-001-01)`);
  }
  if (announced === 'SUPPRESSION_CREATED') {
    const suppression = await readers.suppressions.loadSuppression(tx, record.aggregateId);
    if (suppression === undefined) throw missing(record, 'suppression');
    return suppressionCreatedEvent(context, suppression);
  }
  if (announced === 'REVIEW_REQUESTED') {
    const review = await readers.reviews.loadReview(tx, record.aggregateId);
    if (review === undefined) throw missing(record, 'review');
    return reviewRequestedEvent(context, review);
  }
  const notification = await readers.notifications.loadNotification(tx, record.aggregateId);
  if (notification === undefined) throw missing(record, 'notification');
  if (announced === 'NOTIFICATION_CREATED') return notificationCreatedEvent(context, notification);
  const attempts = await readers.notifications.listDeliveryAttempts(tx, notification.id);
  switch (key) {
    case 'Notification:dispatchNotification':
    case 'Notification:resendNotification':
      return notificationSentEvent(context, notification, record, attempts);
    case 'Notification:recordDelivered':
      return notificationDeliveredEvent(context, notification, record, attempts);
    case 'Notification:recordDeliveryFailed':
      return attemptFailedEvent(context, notification, record, attempts);
    case 'Notification:failNotification':
    case 'Notification:abandonRetry':
      return finalFailureEvent(context, notification, record, attempts);
    default:
      throw new TypeError(`${key}: no builder for ${announced}`);
  }
}

export function createOutboxTransitionSink(options: {
  readonly outbox: Outbox;
  readonly readers: SinkReaders;
  readonly audit: (tx: Transaction, input: AuditEventInput) => Promise<unknown>;
}): TransitionSink {
  const { outbox, readers, audit } = options;
  if (!isRecord(outbox) || typeof outbox.append !== 'function') {
    throw new TypeError('createOutboxTransitionSink: outbox must provide append');
  }
  return Object.freeze({
    kind: 'OUTBOX' as const,
    async record(
      tx: Transaction,
      records: readonly TransitionRecord[],
      context: TransitionContext,
    ): Promise<void> {
      for (const record of records) {
        const event = await eventOf(readers, tx, record, { actor: context.actor });
        // never caught: a failing append rolls the state change back (AC-1 atomicity)
        if (event !== undefined) await outbox.append(tx, event);
      }
    },
    async flag(tx: Transaction, flag: NeedsPersonFlag, context: TransitionContext): Promise<void> {
      await audit(tx, {
        actor: context.actor,
        action: NEEDS_PERSON_ACTION,
        resource: { type: 'notification', id: flag.aggregateId },
        reason: flag.reason,
        after: { delivery_attempt_id: flag.deliveryAttemptId, escalate: flag.escalate },
      });
    },
  });
}
