import type {
  NotificationCreatedPayloadV1,
  NotificationDeliveredPayloadV1,
  NotificationFailedPayloadV1,
  NotificationSentPayloadV1,
  ReviewRequestedPayloadV1,
  ReviewSubmittedPayloadV1,
  SuppressionCreatedPayloadV1,
} from '@fixora/event-types';
import type { OutboxEventInput } from '@fixora/platform-outbox';

import {
  ENGAGEMENT_EVENT_AGGREGATES,
  ENGAGEMENT_PRODUCER,
  type EngagementEventIdentity,
  NOTIFICATION_CREATED,
  NOTIFICATION_DELIVERED,
  NOTIFICATION_FAILED,
  NOTIFICATION_SENT,
  REVIEW_REQUESTED,
  REVIEW_SUBMITTED,
  SUPPRESSION_CREATED,
} from '../../contracts/events.js';
import type {
  DeliveryAttempt,
  Notification,
  Review,
  Suppression,
} from '../../domain/aggregates/model.js';
import type { TransitionRecord } from '../../domain/state-machines/common.js';
import type { TransitionContext } from '../ports/transition-sink.js';

/**
 * The outbox inputs of the six Engagement events (FIX-ENG-004 plan section 3, D-1), built from the
 * rows as the repositories saved them, inside the transaction of the state change. Pure: no clock,
 * no I/O. The outbox mints `event_id` and `recorded_at`, takes the correlation (and, inside a
 * consumer, the causation) from the unit of work and validates the whole envelope against the
 * registered schema before any statement (FIX-EVT-002). Payloads carry identifiers, closed codes and
 * instants: never a recipient id, a subject or body, template wording, a provider reference, an
 * address or free text (specification section 18). A builder refuses a row that does not show the
 * fact its event announces (a `TypeError`, so the command fails closed and rolls back).
 */

export interface EventContext {
  readonly actor: TransitionContext['actor'];
}

function envelope(
  context: EventContext,
  identity: EngagementEventIdentity,
  aggregate: { readonly type: string; readonly id: string },
  occurredAt: Date,
  payload: object,
): OutboxEventInput {
  return Object.freeze({
    event_type: identity.eventType,
    event_version: identity.version,
    producer: ENGAGEMENT_PRODUCER,
    aggregate_type: aggregate.type,
    aggregate_id: aggregate.id,
    occurred_at: occurredAt,
    actor_type: context.actor.type,
    actor_id: context.actor.id,
    market_id: null,
    causation_id: null,
    payload: Object.freeze({ ...payload }),
  });
}

const iso = (value: Date): string => value.toISOString();

function refuse(identity: EngagementEventIdentity, what: string): never {
  throw new TypeError(`${identity.constant}: ${what}`);
}

const notificationAggregate = (n: Notification) => ({
  type: ENGAGEMENT_EVENT_AGGREGATES.notification,
  id: n.id,
});

/** The attempt the record names, which must be one of the notification's. */
function attemptOf(
  identity: EngagementEventIdentity,
  record: TransitionRecord,
  attempts: readonly DeliveryAttempt[],
): DeliveryAttempt {
  const attempt = attempts.find((a) => a.id === record.deliveryAttemptId);
  if (attempt === undefined)
    refuse(identity, 'the attempt of the record is not one of the notification');
  return attempt;
}

export function notificationCreatedEvent(context: EventContext, n: Notification): OutboxEventInput {
  const payload: NotificationCreatedPayloadV1 = {
    notification_id: n.id,
    notification_type: n.notificationType,
    channel: n.channel,
    related_record_type: n.relatedRecordType,
    related_record_id: n.relatedRecordId,
    source_event_id: n.sourceEventId,
    template_version_id: n.templateVersionId,
    created_at: iso(n.createdAt),
  };
  return envelope(context, NOTIFICATION_CREATED, notificationAggregate(n), n.createdAt, payload);
}

export function notificationSentEvent(
  context: EventContext,
  n: Notification,
  record: TransitionRecord,
  attempts: readonly DeliveryAttempt[],
): OutboxEventInput {
  const attempt = attemptOf(NOTIFICATION_SENT, record, attempts);
  if (attempt.outcomeCode !== null) refuse(NOTIFICATION_SENT, 'the attempt is not open');
  // FIX-ENG-002 review m1: why delivery was permitted, never a claimed consent
  const basis = record.consentBasis;
  if (basis === undefined) refuse(NOTIFICATION_SENT, 'the record carries no consent basis');
  const payload: NotificationSentPayloadV1 = {
    notification_id: n.id,
    delivery_attempt_id: attempt.id,
    attempt_number: attempt.attemptNumber,
    channel: n.channel,
    consent_basis: basis,
    sent_at: iso(attempt.attemptedAt),
  };
  return envelope(
    context,
    NOTIFICATION_SENT,
    notificationAggregate(n),
    attempt.attemptedAt,
    payload,
  );
}

export function notificationDeliveredEvent(
  context: EventContext,
  n: Notification,
  record: TransitionRecord,
  attempts: readonly DeliveryAttempt[],
): OutboxEventInput {
  const attempt = attemptOf(NOTIFICATION_DELIVERED, record, attempts);
  // section 17: only an exact DELIVERED answer is ever announced as delivered
  if (attempt.outcomeCode !== 'DELIVERED' || attempt.outcomeRecordedAt === null) {
    refuse(NOTIFICATION_DELIVERED, 'the attempt is not recorded DELIVERED');
  }
  const payload: NotificationDeliveredPayloadV1 = {
    notification_id: n.id,
    delivery_attempt_id: attempt.id,
    channel: n.channel,
    delivered_at: iso(attempt.outcomeRecordedAt),
  };
  return envelope(
    context,
    NOTIFICATION_DELIVERED,
    notificationAggregate(n),
    attempt.outcomeRecordedAt,
    payload,
  );
}

/** `recordDeliveryFailed`: one attempt failed; the retry rule decides next (final `false`). */
export function attemptFailedEvent(
  context: EventContext,
  n: Notification,
  record: TransitionRecord,
  attempts: readonly DeliveryAttempt[],
): OutboxEventInput {
  const attempt = attemptOf(NOTIFICATION_FAILED, record, attempts);
  const outcome = attempt.outcomeCode;
  if (
    (outcome !== 'FAILED_TRANSIENT' && outcome !== 'FAILED_PERMANENT') ||
    attempt.outcomeRecordedAt === null
  ) {
    refuse(NOTIFICATION_FAILED, 'the attempt is not recorded as a failure');
  }
  const payload: NotificationFailedPayloadV1 = {
    notification_id: n.id,
    delivery_attempt_id: attempt.id,
    channel: n.channel,
    final: false,
    outcome_code: outcome,
    final_reason: null,
    escalate: false,
    failed_at: iso(attempt.outcomeRecordedAt),
  };
  return envelope(
    context,
    NOTIFICATION_FAILED,
    notificationAggregate(n),
    attempt.outcomeRecordedAt,
    payload,
  );
}

/** `failNotification` and `abandonRetry`: the notice ended `FAILED_FINAL`, escalated (invariant 6). */
export function finalFailureEvent(
  context: EventContext,
  n: Notification,
  record: TransitionRecord,
  attempts: readonly DeliveryAttempt[],
): OutboxEventInput {
  if (record.finalReason === undefined || record.escalate !== true) {
    refuse(NOTIFICATION_FAILED, 'a final failure carries its reason and is escalated');
  }
  const latest = attempts.at(-1);
  const payload: NotificationFailedPayloadV1 = {
    notification_id: n.id,
    delivery_attempt_id: record.deliveryAttemptId ?? latest?.id ?? null,
    channel: n.channel,
    final: true,
    outcome_code: null,
    final_reason: record.finalReason,
    escalate: true,
    failed_at: iso(n.stateChangedAt),
  };
  return envelope(
    context,
    NOTIFICATION_FAILED,
    notificationAggregate(n),
    n.stateChangedAt,
    payload,
  );
}

export function suppressionCreatedEvent(context: EventContext, s: Suppression): OutboxEventInput {
  const payload: SuppressionCreatedPayloadV1 = {
    suppression_id: s.id,
    channel: s.channel,
    effective_at: iso(s.effectiveAt),
  };
  return envelope(
    context,
    SUPPRESSION_CREATED,
    { type: ENGAGEMENT_EVENT_AGGREGATES.suppression, id: s.id },
    s.effectiveAt,
    payload,
  );
}

export function reviewRequestedEvent(context: EventContext, r: Review): OutboxEventInput {
  const payload: ReviewRequestedPayloadV1 = {
    review_id: r.id,
    work_order_id: r.workOrderId,
    requested_at: iso(r.requestedAt),
  };
  return envelope(
    context,
    REVIEW_REQUESTED,
    { type: ENGAGEMENT_EVENT_AGGREGATES.review, id: r.id },
    r.requestedAt,
    payload,
  );
}

/** FIX-HO-014 P4-4: the submission, once; identifiers and the instant only, never an answer. */
export function reviewSubmittedEvent(context: EventContext, r: Review): OutboxEventInput {
  if (r.state !== 'SUBMITTED' || r.submittedAt === null) {
    refuse(REVIEW_SUBMITTED, 'the review is not recorded SUBMITTED');
  }
  const payload: ReviewSubmittedPayloadV1 = {
    review_id: r.id,
    work_order_id: r.workOrderId,
    submitted_at: iso(r.submittedAt),
  };
  return envelope(
    context,
    REVIEW_SUBMITTED,
    { type: ENGAGEMENT_EVENT_AGGREGATES.review, id: r.id },
    r.submittedAt,
    payload,
  );
}
