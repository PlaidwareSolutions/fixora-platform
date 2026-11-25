import { AppError } from '@fixora/platform-errors';

import type { DeliveryAttempt, Notification, NotificationChange } from '../aggregates/model.js';
import { ENGAGEMENT_DELIVERY_NOT_PERMITTED } from '../errors/engagement-rule-errors.js';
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
  type Eligibility,
  type FailureStep,
  classifyOutcome,
  deliveryEligibility,
  failureStepOf,
  latestAttempt,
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
    change: mintChange({ id: notification.id, state: to, version: notification.version }),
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
  requireEligible(deliveryEligibility(n, input.facts, operation));
  return result(n, operation, to, { deliveryAttemptId: attempt.id });
}

// SENT -> DELIVERED and SENT -> FAILED: the channel's answer (decision D-5) -----------------------

/**
 * The one answer move due for a `SENT` notification, from its latest attempt's outcome, or `null`
 * when the outcome is ambiguous (none yet, `UNKNOWN` or a code outside the vocabulary): the notice
 * stays `SENT` until reconciled, never more (specification section 17; Constitution section 23).
 */
export function deliveryOutcomeStep(
  notification: Notification,
  attempts: readonly DeliveryAttempt[],
): 'recordDelivered' | 'recordDeliveryFailed' | null {
  assertNotification(notification, 'deliveryOutcomeStep');
  const latest = latestAttempt(attemptsOf(notification, attempts, 'deliveryOutcomeStep'));
  // only where the table holds the answer moves (SENT)
  if (
    targetOf(NOTIFICATION_MACHINE, notification.state, 'recordDelivered') === undefined ||
    latest === undefined
  ) {
    return null;
  }
  const outcome = classifyOutcome(latest.outcomeCode);
  if (outcome === 'DELIVERED') return 'recordDelivered';
  if (outcome === 'FAILED') return 'recordDeliveryFailed';
  return null;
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
  if (outcome === 'AMBIGUOUS') throw precondition('OUTCOME_AMBIGUOUS');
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
  if (outcome === 'AMBIGUOUS') throw precondition('OUTCOME_AMBIGUOUS');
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
  return result(n, operation, to);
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
  return deliveryEligibility(notification, facts, 'retryStep').eligible
    ? 'resendNotification'
    : 'abandonRetry';
}

export function resendNotification(
  notification: Notification,
  input: SendInput,
): NotificationResult {
  const operation = 'resendNotification';
  const { n, to } = begin(notification, operation);
  const attempts = attemptsOf(n, input.attempts, operation);
  const attempt = openAttempt(attempts);
  if (attempts.length < 2) throw precondition('NO_EARLIER_ATTEMPT');
  if (attempts.slice(0, -1).some((a) => classifyOutcome(a.outcomeCode) !== 'FAILED')) {
    throw precondition('EARLIER_ATTEMPT_NOT_FAILED');
  }
  requireOwnTemplateVersion(n, input.templateVersion, operation);
  requireEligible(deliveryEligibility(n, input.facts, operation));
  return result(n, operation, to, { deliveryAttemptId: attempt.id });
}

export function abandonRetry(
  notification: Notification,
  input: { readonly facts: unknown },
): NotificationResult {
  const operation = 'abandonRetry';
  const { n, to } = begin(notification, operation);
  const eligibility = deliveryEligibility(n, input.facts, operation);
  if (eligibility.eligible) throw precondition('STILL_ELIGIBLE');
  return result(n, operation, to, {
    finalReason: 'NOT_ELIGIBLE',
    eligibilityReason: eligibility.reason,
    escalate: true,
  });
}
