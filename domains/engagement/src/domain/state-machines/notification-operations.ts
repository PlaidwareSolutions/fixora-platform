import { AppError } from '@fixora/platform-errors';

import type { DeliveryAttempt, Notification, NotificationChange } from '../aggregates/model.js';
import {
  ENGAGEMENT_DELIVERY_NOT_PERMITTED,
  ENGAGEMENT_INVALID_STATE_TRANSITION,
} from '../errors/engagement-rule-errors.js';
import type { NotificationState } from '../value-objects/vocabulary.js';
import { mintChange } from './changes.js';
import {
  type TransitionRecord,
  assertNotification,
  attemptsOf,
  moveTarget,
  precondition,
  record,
} from './common.js';
import {
  type ConsentFact,
  type DeliveryFacts,
  type Eligibility,
  type FailureStep,
  classifyOutcome,
  eligibilityOf,
  failureStepOf,
  isRetryableOutcome,
  latestAttempt,
  readRetryPolicy,
  requireOwnTemplateVersion,
} from './delivery-rules.js';
import { NOTIFICATION_MACHINE, type NotificationOperation, targetOf } from './transitions.js';

/**
 * The Notification operations of FIX-ENG-003 (plan section 3): one explicit operation per row of
 * the table, each a pure function of the loaded notification and explicit inputs. Each first looks
 * its row up (a pair the table does not hold is `ENGAGEMENT_INVALID_STATE_TRANSITION`), then checks
 * its guard, and returns the minted change to save under the version it read (decision D-2) and
 * one transition record, or throws having written nothing. No operation takes a channel, a
 * recipient or a provider reference: a send and every retry go to the notification's own recipient
 * on its own channel (specification section 17), and no rule reads the provider's id (invariant 5).
 */

export interface NotificationResult {
  readonly change: NotificationChange;
  readonly transition: TransitionRecord;
}

/** What a send needs: the template version it renders, the attempts loaded, the live facts. */
export interface SendInput {
  /** The notification's own template version, loaded (invariant 4). */
  readonly templateVersion: unknown;
  /** Every attempt of the notification, the one being made included (decision D-4). */
  readonly attempts: readonly DeliveryAttempt[];
  /** Consent, preference and suppressions read at decision time (decision D-8). */
  readonly facts: unknown;
}

function result(
  notification: Notification,
  operation: NotificationOperation,
  to: NotificationState,
  extra: Parameters<typeof record>[5] = {},
): NotificationResult {
  return Object.freeze({
    // FIX-ENG-007 D-6: the final reason is saved with the move into FAILED_FINAL
    change: mintChange(
      extra.finalReason === undefined
        ? { id: notification.id, state: to, version: notification.version }
        : {
            id: notification.id,
            state: to,
            version: notification.version,
            finalReason: extra.finalReason,
          },
    ),
    transition: record(
      NOTIFICATION_MACHINE,
      operation,
      notification,
      notification.state,
      to,
      extra,
    ),
  });
}

function begin(
  notification: unknown,
  operation: NotificationOperation,
): { readonly n: Notification; readonly to: NotificationState } {
  assertNotification(notification, operation);
  return { n: notification, to: moveTarget(NOTIFICATION_MACHINE, notification.state, operation) };
}

/** The basis an eligible recheck rested on (review m1); the recheck already held it to the facts. */
function basisOf(facts: unknown): 'RECORDED_CONSENT' | 'NOT_REQUIRED' {
  const { basis } = (facts as DeliveryFacts & { consent: ConsentFact }).consent;
  if (basis === null) throw new TypeError('a permitted send rests on a consent basis');
  return basis;
}

function requireEligible(eligibility: Eligibility): void {
  if (!eligibility.eligible) {
    throw new AppError(ENGAGEMENT_DELIVERY_NOT_PERMITTED, {
      details: { reason: eligibility.reason },
    });
  }
}

/** The open attempt being made: the latest, with no outcome yet (decision D-4). */
function openAttempt(attempts: readonly DeliveryAttempt[]): DeliveryAttempt {
  const latest = latestAttempt(attempts);
  if (latest === undefined) throw precondition('NO_ATTEMPT');
  if (latest.outcomeCode !== null) throw precondition('NO_OPEN_ATTEMPT');
  return latest;
}

// CREATED -> QUEUED ----------------------------------------------------------------------------

export function queueNotification(notification: Notification): NotificationResult {
  const { n, to } = begin(notification, 'queueNotification');
  return result(n, 'queueNotification', to);
}

// QUEUED -> SENT: the first attempt is handed to the channel ------------------------------------

export function dispatchNotification(
  notification: Notification,
  input: SendInput,
): NotificationResult {
  const operation = 'dispatchNotification';
  const { n, to } = begin(notification, operation);
  const attempts = attemptsOf(n, input.attempts, operation);
  const attempt = openAttempt(attempts);
  if (attempts.length !== 1) throw precondition('NOT_FIRST_ATTEMPT');
  requireOwnTemplateVersion(n, input.templateVersion, operation);
  requireEligible(eligibilityOf(n, input.facts, operation));
  return result(n, operation, to, {
    deliveryAttemptId: attempt.id,
    consentBasis: basisOf(input.facts),
  });
}

// QUEUED -> FAILED_FINAL: a promotional notice the recheck refused (FIX-ENG-007 D-7, D-8) --------

/**
 * A promotional notice the recheck refuses ends `FAILED_FINAL` with `NOT_ELIGIBLE` and the reason,
 * NOT escalated (D-8: a person said no, the policy is undecided or the channel is off, none of which
 * is a communication failure). A transactional notice is refused with the state-transition error:
 * it keeps the withheld mark of FIX-ENG-004 D-8 and is never ended here.
 */
export function refusePromotional(
  notification: Notification,
  input: { readonly facts: unknown },
): NotificationResult {
  const operation = 'refusePromotional';
  const { n, to } = begin(notification, operation);
  if (n.messageClass !== 'PROMOTIONAL') {
    throw new AppError(ENGAGEMENT_INVALID_STATE_TRANSITION, {
      details: { aggregate: 'Notification', from: n.state, operation },
    });
  }
  const eligibility = eligibilityOf(n, input.facts, operation);
  if (eligibility.eligible) throw precondition('STILL_ELIGIBLE');
  return result(n, operation, to, {
    finalReason: 'NOT_ELIGIBLE',
    eligibilityReason: eligibility.reason,
    escalate: false,
  });
}

// SENT -> DELIVERED and SENT -> FAILED: the channel's answer (decision D-5) -----------------------

/**
 * What a `SENT` notification's latest attempt calls for (decision D-5, review M1):
 * - `recordDelivered` / `recordDeliveryFailed`: the answer move due;
 * - `AWAIT_ANSWER`: no outcome recorded yet (a timeout, a lost or late answer): the attempt stays
 *   open and the notice stays `SENT`; a later provider fact may still be recorded on the attempt;
 * - `NEEDS_PERSON`: the attempt holds a terminal answer that can never be mapped (`UNKNOWN` or a
 *   code outside the vocabulary). It is never delivered and never failed: no arrow carries it, so
 *   the notice stays `SENT` and is flagged for a person (OD-ENG-003-01, lead item);
 * - `NOT_APPLICABLE`: the notification is not `SENT`, or has no attempt.
 * Nothing becomes assumed success (specification section 17; Constitution section 23).
 */
export type DeliveryOutcomeStep =
  | { readonly operation: 'recordDelivered' | 'recordDeliveryFailed' }
  | { readonly operation: null; readonly awaiting: 'AWAIT_ANSWER' }
  | {
      readonly operation: null;
      readonly awaiting: 'NEEDS_PERSON';
      readonly reason: 'OUTCOME_UNRESOLVED';
      readonly escalate: true;
      readonly deliveryAttemptId: string;
    }
  | { readonly operation: null; readonly awaiting: 'NOT_APPLICABLE' };

export function deliveryOutcomeStep(
  notification: Notification,
  attempts: readonly DeliveryAttempt[],
): DeliveryOutcomeStep {
  assertNotification(notification, 'deliveryOutcomeStep');
  const latest = latestAttempt(attemptsOf(notification, attempts, 'deliveryOutcomeStep'));
  // only where the table holds the answer moves (SENT)
  if (
    targetOf(NOTIFICATION_MACHINE, notification.state, 'recordDelivered') === undefined ||
    latest === undefined
  ) {
    return Object.freeze({ operation: null, awaiting: 'NOT_APPLICABLE' });
  }
  const outcome = classifyOutcome(latest.outcomeCode);
  if (outcome === 'DELIVERED') return Object.freeze({ operation: 'recordDelivered' });
  if (outcome === 'FAILED') return Object.freeze({ operation: 'recordDeliveryFailed' });
  if (outcome === 'OPEN') return Object.freeze({ operation: null, awaiting: 'AWAIT_ANSWER' });
  return Object.freeze({
    operation: null,
    awaiting: 'NEEDS_PERSON',
    reason: 'OUTCOME_UNRESOLVED',
    escalate: true,
    deliveryAttemptId: latest.id,
  });
}

/** An answer that is not a delivery or a failure: pending (open) or unresolved (a dead end). */
function refuseUnanswered(outcome: ReturnType<typeof classifyOutcome>): void {
  if (outcome === 'OPEN') throw precondition('OUTCOME_PENDING');
  if (outcome === 'UNRESOLVED') throw precondition('OUTCOME_UNRESOLVED');
}

export function recordDelivered(
  notification: Notification,
  input: { readonly attempts: readonly DeliveryAttempt[] },
): NotificationResult {
  const operation = 'recordDelivered';
  const { n, to } = begin(notification, operation);
  const latest = latestAttempt(attemptsOf(n, input.attempts, operation));
  if (latest === undefined) throw precondition('NO_ATTEMPT');
  const outcome = classifyOutcome(latest.outcomeCode);
  refuseUnanswered(outcome);
  if (outcome !== 'DELIVERED') throw precondition('OUTCOME_NOT_DELIVERED');
  return result(n, operation, to, { deliveryAttemptId: latest.id });
}

export function recordDeliveryFailed(
  notification: Notification,
  input: { readonly attempts: readonly DeliveryAttempt[] },
): NotificationResult {
  const operation = 'recordDeliveryFailed';
  const { n, to } = begin(notification, operation);
  const latest = latestAttempt(attemptsOf(n, input.attempts, operation));
  if (latest === undefined) throw precondition('NO_ATTEMPT');
  const outcome = classifyOutcome(latest.outcomeCode);
  refuseUnanswered(outcome);
  if (outcome !== 'FAILED') throw precondition('OUTCOME_NOT_FAILED');
  return result(n, operation, to, { deliveryAttemptId: latest.id });
}

// FAILED -> RETRYING and FAILED -> FAILED_FINAL: one deterministic step (decision D-7) -----------

export interface FailureInput {
  readonly attempts: readonly DeliveryAttempt[];
  /** The engineering retry configuration, or null: no retry (decision D-7). */
  readonly retryPolicy: unknown;
}

/** The one move due for a `FAILED` notification; `scheduleRetry` and `failNotification` use it. */
export function failureStep(notification: Notification, input: FailureInput): FailureStep {
  assertNotification(notification, 'failureStep');
  return failureStepOf(attemptsOf(notification, input.attempts, 'failureStep'), input.retryPolicy);
}

export function scheduleRetry(notification: Notification, input: FailureInput): NotificationResult {
  const operation = 'scheduleRetry';
  const { n, to } = begin(notification, operation);
  const step = failureStepOf(attemptsOf(n, input.attempts, operation), input.retryPolicy);
  if (step.operation !== operation) throw precondition(step.reason);
  // review m6: the configuration the decision used, for audit and the event
  const policy = readRetryPolicy(input.retryPolicy);
  return result(n, operation, to, policy === null ? {} : { retryPolicy: policy });
}

export function failNotification(
  notification: Notification,
  input: FailureInput,
): NotificationResult {
  const operation = 'failNotification';
  const { n, to } = begin(notification, operation);
  const step = failureStepOf(attemptsOf(n, input.attempts, operation), input.retryPolicy);
  if (step.operation !== operation) throw precondition('RETRY_STILL_ALLOWED');
  // decision D-10: which notices are critical is undecided (OD-W7-18), so every one is flagged
  return result(n, operation, to, { finalReason: step.reason, escalate: true });
}

// RETRYING -> SENT and RETRYING -> FAILED_FINAL: the retry, after the recheck (D-7, D-8) ---------

/** The one move due for a `RETRYING` notification: the recheck decides, as it does for the send. */
export function retryStep(
  notification: Notification,
  facts: unknown,
): 'resendNotification' | 'abandonRetry' {
  assertNotification(notification, 'retryStep');
  return eligibilityOf(notification, facts, 'retryStep').eligible
    ? 'resendNotification'
    : 'abandonRetry';
}

/** A resend also takes the retry configuration that bounds it (review m2). */
export interface ResendInput extends SendInput {
  readonly retryPolicy: unknown;
}

export function resendNotification(
  notification: Notification,
  input: ResendInput,
): NotificationResult {
  const operation = 'resendNotification';
  const { n, to } = begin(notification, operation);
  const attempts = attemptsOf(n, input.attempts, operation);
  const attempt = openAttempt(attempts);
  if (attempts.length < 2) throw precondition('NO_EARLIER_ATTEMPT');
  // review m2: only a transient failure is ever retried, so every earlier attempt is exactly that
  if (attempts.slice(0, -1).some((a) => !isRetryableOutcome(a.outcomeCode))) {
    throw precondition('EARLIER_ATTEMPT_NOT_TRANSIENT');
  }
  // review m2: the attempt being made counts against the budget that allowed the retry
  const policy = readRetryPolicy(input.retryPolicy);
  if (policy === null) throw precondition('RETRY_POLICY_UNCONFIGURED');
  if (attempts.length > policy.maxAttempts) throw precondition('RETRY_BUDGET_EXHAUSTED');
  requireOwnTemplateVersion(n, input.templateVersion, operation);
  requireEligible(eligibilityOf(n, input.facts, operation));
  return result(n, operation, to, {
    deliveryAttemptId: attempt.id,
    consentBasis: basisOf(input.facts),
  });
}

export function abandonRetry(
  notification: Notification,
  input: { readonly facts: unknown },
): NotificationResult {
  const operation = 'abandonRetry';
  const { n, to } = begin(notification, operation);
  const eligibility = eligibilityOf(n, input.facts, operation);
  if (eligibility.eligible) throw precondition('STILL_ELIGIBLE');
  return result(n, operation, to, {
    finalReason: 'NOT_ELIGIBLE',
    eligibilityReason: eligibility.reason,
    // FIX-ENG-007 D-8: a promotional refusal is not a communication failure
    escalate: n.messageClass !== 'PROMOTIONAL',
  });
}
