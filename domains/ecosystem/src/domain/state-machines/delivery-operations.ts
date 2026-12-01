import type { WebhookDelivery, WebhookDeliveryStateChange } from '../aggregates/model.js';
import { assertThat } from '../value-objects/checks.js';
import { classifyDeliveryAnswer, deliveryAnswerStep } from './answers.js';
import { mintChange } from './changes.js';
import {
  type PreSendReason,
  type TransitionRecord,
  assertDelivery,
  isPreSendReason,
  moveTarget,
  precondition,
  record,
} from './common.js';
import { type DeliveryFacts, assertDeliverable, deliveryRefusal } from './invariant-rules.js';
import { DELIVERY_MACHINE, type DeliveryOperation } from './transitions.js';

/**
 * The `WebhookDelivery` operations (FIX-ECO-003 plan section 3, decisions D-4 to D-7). Pure
 * functions of the loaded delivery and explicit inputs, each returning the minted change to save
 * under the version it read and one transition record, or throwing having written nothing.
 *
 * The order of one attempt (decision D-4; FIX-ECO-006 D-8; review m1): the command reads the facts
 * and runs `assertAttemptPermitted` BEFORE the call (a refusal ends the delivery before anything is
 * sent), the transport makes the attempt with the delivery's own id, and then, in one transaction: a
 * pre-send refusal moves
 * `PENDING -> FAILED_FINAL` (or `RETRYING -> FAILED_FINAL`) and never passes through `SENT`; any
 * other outcome first records the attempt (`dispatchDelivery` or `resendDelivery`, into `SENT`),
 * which deliverability NEVER refuses: an attempt that was made is recorded even if the entitlement
 * was revoked or the integration disabled after the call (Constitution section 23), and then the
 * answer (`deliveryAnswerStep`: `ACKNOWLEDGED`, `RETRYING` or `FAILED_FINAL`). A
 * crash after the attempt and before that commit leaves the delivery where it was; the next attempt
 * carries the same delivery id, which the receiver deduplicates (invariant 3).
 */

export interface DeliveryMove {
  readonly change: WebhookDeliveryStateChange;
  readonly transition: TransitionRecord;
}

function move(
  delivery: WebhookDelivery,
  operation: DeliveryOperation,
  extra: Parameters<typeof record>[5] = {},
): DeliveryMove {
  const to = moveTarget(DELIVERY_MACHINE, delivery.state, operation);
  return Object.freeze({
    change: mintChange({ id: delivery.id, state: to, version: delivery.version }),
    transition: record(DELIVERY_MACHINE, operation, delivery, delivery.state, to, extra),
  });
}

/**
 * The gate of an attempt (decision D-7; review m1): called BEFORE the transport call, never when
 * recording one. The delivery must be `PENDING` (a first attempt) or `RETRYING` (a retry), its
 * integration must operate and its entitlement must be current; otherwise nothing is sent and the
 * caller ends the delivery with `refuseDeliveryBeforeSend` or `abandonDelivery` (`NOT_DELIVERABLE`).
 */
export function assertAttemptPermitted(delivery: WebhookDelivery, facts: DeliveryFacts): void {
  assertDelivery(delivery, 'assertAttemptPermitted');
  const operation = delivery.state === 'RETRYING' ? 'resendDelivery' : 'dispatchDelivery';
  moveTarget(DELIVERY_MACHINE, delivery.state, operation);
  assertDeliverable(delivery, facts, 'assertAttemptPermitted');
}

/**
 * `DeliverWebhook`: the first attempt WAS made (`PENDING -> SENT`). Recording it is never refused
 * by deliverability: the gate was `assertAttemptPermitted` before the call (review m1).
 */
export function dispatchDelivery(delivery: WebhookDelivery): DeliveryMove {
  assertDelivery(delivery, 'dispatchDelivery');
  return move(delivery, 'dispatchDelivery');
}

/** The retry WAS made (`RETRYING -> SENT`, amendment A-2); recorded as `dispatchDelivery`. */
export function resendDelivery(delivery: WebhookDelivery): DeliveryMove {
  assertDelivery(delivery, 'resendDelivery');
  return move(delivery, 'resendDelivery');
}

/**
 * `SENT -> ACKNOWLEDGED` only on a CONFIRMED partner answer (a 2xx within the deadline and the cap,
 * decision D-5). A timeout, a lost answer, an invalid answer, an unknown kind or nothing at all is
 * refused (`ANSWER_NOT_CONFIRMED`) and the delivery is not acknowledged.
 */
export function acknowledgeDelivery(delivery: WebhookDelivery, answer: unknown): DeliveryMove {
  assertDelivery(delivery, 'acknowledgeDelivery');
  moveTarget(DELIVERY_MACHINE, delivery.state, 'acknowledgeDelivery');
  if (classifyDeliveryAnswer(answer) !== 'CONFIRMED') throw precondition('ANSWER_NOT_CONFIRMED');
  return move(delivery, 'acknowledgeDelivery', { answer: 'CONFIRMED' });
}

/**
 * `SENT -> RETRYING`: exactly when `deliveryAnswerStep` says a retry is due (a retryable or
 * ambiguous answer, a retry setting configured, attempts left).
 */
export function scheduleDeliveryRetry(
  delivery: WebhookDelivery,
  answer: unknown,
  attemptsMade: number,
  retrySettings: unknown,
): DeliveryMove {
  assertDelivery(delivery, 'scheduleDeliveryRetry');
  moveTarget(DELIVERY_MACHINE, delivery.state, 'scheduleDeliveryRetry');
  const step = deliveryAnswerStep(answer, attemptsMade, retrySettings);
  if (step.operation === 'acknowledgeDelivery') throw precondition('ANSWER_CONFIRMED');
  if (step.operation !== 'scheduleDeliveryRetry') throw precondition('RETRY_NOT_DUE');
  return move(delivery, 'scheduleDeliveryRetry', {
    answer: step.answer,
    retrySettings: step.retrySettings,
    attemptsMade,
  });
}

/**
 * `SENT -> FAILED_FINAL` (amendment A-2): exactly when `deliveryAnswerStep` says the delivery ends
 * (a definite refusal, no retry setting, or the attempts used up). Terminal for automation and
 * flagged for a person (OD-W10-14 A).
 */
export function failDelivery(
  delivery: WebhookDelivery,
  answer: unknown,
  attemptsMade: number,
  retrySettings: unknown,
): DeliveryMove {
  assertDelivery(delivery, 'failDelivery');
  moveTarget(DELIVERY_MACHINE, delivery.state, 'failDelivery');
  const step = deliveryAnswerStep(answer, attemptsMade, retrySettings);
  if (step.operation === 'acknowledgeDelivery') throw precondition('ANSWER_CONFIRMED');
  if (step.operation !== 'failDelivery') throw precondition('RETRY_STILL_ALLOWED');
  return move(delivery, 'failDelivery', {
    answer: step.answer,
    finalReason: step.finalReason,
    escalate: true,
    attemptsMade,
  });
}

function preSendEnd(
  delivery: WebhookDelivery,
  reason: unknown,
  facts: DeliveryFacts | undefined,
  operation: 'refuseDeliveryBeforeSend' | 'abandonDelivery',
): DeliveryMove {
  assertDelivery(delivery, operation);
  moveTarget(DELIVERY_MACHINE, delivery.state, operation);
  assertThat(isPreSendReason(reason), operation, 'reason', 'a pre-send refusal reason');
  // NOT_DELIVERABLE is this domain's own finding: it must be shown by the facts, never asserted
  if (reason === 'NOT_DELIVERABLE') {
    if (facts === undefined) {
      throw new TypeError(`${operation}: facts must be the facts that refuse the delivery`);
    }
    if (deliveryRefusal(delivery, facts, operation) === undefined) {
      throw precondition('STILL_DELIVERABLE');
    }
  }
  return move(delivery, operation, { finalReason: reason as PreSendReason, escalate: true });
}

/**
 * `PENDING -> FAILED_FINAL` (amendment A-2): nothing was sent and no attempt is counted. The reason
 * is the transport's pre-send refusal (`DESTINATION_REFUSED`, `SECRET_UNAVAILABLE`) or this
 * domain's recheck (`NOT_DELIVERABLE`, which needs the refusing facts). Flagged for a person.
 */
export function refuseDeliveryBeforeSend(
  delivery: WebhookDelivery,
  reason: PreSendReason,
  facts?: DeliveryFacts,
): DeliveryMove {
  return preSendEnd(delivery, reason, facts, 'refuseDeliveryBeforeSend');
}

/** `RETRYING -> FAILED_FINAL`: the retry is refused before it is sent, as `refuseDeliveryBeforeSend`. */
export function abandonDelivery(
  delivery: WebhookDelivery,
  reason: PreSendReason,
  facts?: DeliveryFacts,
): DeliveryMove {
  return preSendEnd(delivery, reason, facts, 'abandonDelivery');
}
