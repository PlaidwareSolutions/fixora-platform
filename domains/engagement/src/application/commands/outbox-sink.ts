import type { AuditEventInput } from '@fixora/platform-audit';
import type { Transaction } from '@fixora/platform-database';
import type { Outbox, OutboxEventInput } from '@fixora/platform-outbox';
import { isRecord } from '@fixora/shared-types';

import type {
  Notification,
  NotificationRepository,
  PromotionalSendRepository,
  ReferralRepository,
  ReviewRepository,
  SuppressionRepository,
} from '../../domain/aggregates/model.js';
import type { TransitionRecord } from '../../domain/state-machines/common.js';
import { settlementOf } from '../../domain/state-machines/promotional-settlement.js';
import type {
  NeedsPersonFlag,
  TransitionContext,
  TransitionSink,
} from '../ports/transition-sink.js';
import {
  type CampaignSettlement,
  type EventContext,
  attemptFailedEvent,
  finalFailureEvent,
  notificationCreatedEvent,
  notificationDeliveredEvent,
  notificationSentEvent,
  referralCreatedEvent,
  reviewRequestedEvent,
  reviewSubmittedEvent,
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
 * a record the table does not list is a `TypeError`, so a new operation cannot ship without deciding
 * its event. (`Review:submitReview` was marked undecided until FIX-HO-014 Part 4 decided it with the
 * founder's form, P4-4; the marker went with it.)
 *
 * A flag for a person (an unmappable terminal answer, FIX-ENG-003 D-5) publishes no event: none is
 * catalogued. It is one audit row `engagement.notification.needs-person` with the attempt id and the
 * closed reason, the record the named engineer of the OD-W7-19 path reads (D-5).
 */

export interface SinkReaders {
  readonly notifications: Pick<NotificationRepository, 'loadNotification' | 'listDeliveryAttempts'>;
  readonly suppressions: Pick<SuppressionRepository, 'loadSuppression'>;
  readonly reviews: Pick<ReviewRepository, 'loadReview'>;
  /** FIX-ENG-008 D-8: the referral a creation announces. */
  readonly referrals: Pick<ReferralRepository, 'loadReferral'>;
  /** FIX-ENG-007 D-6: the settlement of a promotional send, in the transaction of the move. */
  readonly promotionalSends: Pick<
    PromotionalSendRepository,
    'lockByCampaignRecipient' | 'listNotices' | 'settle'
  >;
}

/** The audit action of a promotional send's settlement (FIX-ENG-007 plan section 8). */
export const PROMOTIONAL_SETTLED_ACTION = 'engagement.promotional.settled';

export const NO_EVENT = 'NO_EVENT';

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
  // FIX-ENG-007 D-7: a refused promotional notice ends at once, announced like any final failure
  'Notification:refusePromotional': 'NOTIFICATION_FAILED',
  'Suppression:createSuppression': 'SUPPRESSION_CREATED',
  'Review:requestReview': 'REVIEW_REQUESTED',
  // FIX-HO-014 P4-4: decided with the founder's form (OD-ENG-001-01, round 34); no answer travels
  'Review:submitReview': 'REVIEW_SUBMITTED',
  // FIX-ENG-008 D-8: section 9 names the creation and a qualified referral only; a share and an
  // attribution publish nothing (an attribution event would tell a consumer that someone joined)
  'Referral:createReferral': 'REFERRAL_CREATED',
  'Referral:markReferralShared': NO_EVENT,
  'Referral:attributeReferral': NO_EVENT,
});

/** The audit action of a flag for a person (D-5). */
export const NEEDS_PERSON_ACTION = 'engagement.notification.needs-person';

const missing = (record: TransitionRecord, what: string): TypeError =>
  new TypeError(`${record.aggregate}:${record.operation}: the ${what} is not in the transaction`);

/**
 * FIX-ENG-007 D-6: in the transaction of a promotional notice's move into `DELIVERED` or
 * `FAILED_FINAL`, the send is locked (after the notice the command already holds), its notices are
 * read as saved and, if it is unsettled and they settle it, the settlement is written once. The
 * answer is the settlement this move made, or `null` (a transactional notice, a send already
 * settled, or one still open). A promotional notice with no send row is a programming error.
 */
async function settle(
  readers: SinkReaders,
  audit: (tx: Transaction, input: AuditEventInput) => Promise<unknown>,
  tx: Transaction,
  notification: Notification,
  context: EventContext,
): Promise<CampaignSettlement | null> {
  if (notification.messageClass !== 'PROMOTIONAL') return null;
  const campaignRecipientId = notification.relatedRecordId;
  if (campaignRecipientId === null) {
    throw new TypeError('a promotional notice names its campaign recipient');
  }
  const send = await readers.promotionalSends.lockByCampaignRecipient(tx, campaignRecipientId);
  if (send === undefined) throw new TypeError('a promotional notice has its promotional send');
  if (send.settledAt !== null) return null;
  const outcome = settlementOf(await readers.promotionalSends.listNotices(tx, campaignRecipientId));
  if (outcome === undefined) return null;
  const settled = await readers.promotionalSends.settle(tx, send.id, {
    outcome,
    settledAt: notification.stateChangedAt,
  });
  await audit(tx, {
    actor: context.actor,
    action: PROMOTIONAL_SETTLED_ACTION,
    resource: { type: 'promotional_send', id: settled.id },
    after: { outcome, notification_id: notification.id },
  });
  return Object.freeze({ campaignRecipientId, outcome });
}

async function eventOf(
  readers: SinkReaders,
  audit: (tx: Transaction, input: AuditEventInput) => Promise<unknown>,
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
  if (announced === 'SUPPRESSION_CREATED') {
    const suppression = await readers.suppressions.loadSuppression(tx, record.aggregateId);
    if (suppression === undefined) throw missing(record, 'suppression');
    return suppressionCreatedEvent(context, suppression);
  }
  if (announced === 'REVIEW_REQUESTED' || announced === 'REVIEW_SUBMITTED') {
    const review = await readers.reviews.loadReview(tx, record.aggregateId);
    if (review === undefined) throw missing(record, 'review');
    return announced === 'REVIEW_REQUESTED'
      ? reviewRequestedEvent(context, review)
      : reviewSubmittedEvent(context, review);
  }
  if (announced === 'REFERRAL_CREATED') {
    const referral = await readers.referrals.loadReferral(tx, record.aggregateId);
    if (referral === undefined) throw missing(record, 'referral');
    return referralCreatedEvent(context, referral);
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
      return notificationDeliveredEvent(
        context,
        notification,
        record,
        attempts,
        await settle(readers, audit, tx, notification, context),
      );
    case 'Notification:recordDeliveryFailed':
      return attemptFailedEvent(context, notification, record, attempts);
    case 'Notification:failNotification':
    case 'Notification:abandonRetry':
    case 'Notification:refusePromotional':
      return finalFailureEvent(
        context,
        notification,
        record,
        attempts,
        await settle(readers, audit, tx, notification, context),
      );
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
        const event = await eventOf(readers, audit, tx, record, { actor: context.actor });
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
