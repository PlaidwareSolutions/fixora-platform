import { AppError } from '@fixora/platform-errors';

import type {
  DeliveryAttempt,
  Notification,
  Referral,
  Review,
  TemplateVersion,
} from '../aggregates/model.js';
import {
  ENGAGEMENT_INVALID_STATE_TRANSITION,
  ENGAGEMENT_PRECONDITION_NOT_MET,
} from '../errors/engagement-rule-errors.js';
import { assertThat, isRecord, isUuid, isVersionNumber } from '../value-objects/checks.js';
import {
  isDeliveryChannel,
  isNotificationState,
  isReferralState,
  isReviewState,
} from '../value-objects/vocabulary.js';
import { type MachineDefinition, targetOf } from './transitions.js';

/**
 * Helpers shared by the operations (FIX-ENG-003 plan section 4). Pure: no clock, no database.
 */

/** Why a notification ended `FAILED_FINAL` (decisions D-7, D-10): closed values only. */
export const FINAL_REASONS = Object.freeze([
  'FAILURE_PERMANENT',
  'RETRY_POLICY_UNCONFIGURED',
  'RETRY_BUDGET_EXHAUSTED',
  'NOT_ELIGIBLE',
] as const);
export type FinalReason = (typeof FINAL_REASONS)[number];

/** Why the recheck before delivery refused (decisions D-8, D-9): closed values only. */
export const ELIGIBILITY_REASONS = Object.freeze([
  'SUPPRESSED',
  'CONSENT_NOT_GRANTED',
  'PREFERENCE_NOT_ENABLED',
  'QUIET_HOURS_UNCONFIGURED',
  // FIX-ENG-007 plan D-4: the promotional recheck's own refusals
  'PROMOTIONAL_DELIVERY_OFF',
  'PROMOTIONAL_POLICY_UNDECIDED',
  'PROMOTIONAL_POLICY_DENIED',
  'PROMOTIONAL_POLICY_UNKNOWN',
] as const);
export type EligibilityReason = (typeof ELIGIBILITY_REASONS)[number];

/**
 * What an operation did, for FIX-ENG-002's audit and FIX-ENG-004's events: closed values and ids
 * only, never a provider reference, wording or a user id.
 */
export interface TransitionRecord {
  readonly aggregate: string;
  readonly operation: string;
  readonly aggregateId: string;
  readonly versionRead: number;
  readonly from: string;
  readonly to: string;
  /** The delivery moves: the attempt whose hand-off or outcome the move follows. */
  readonly deliveryAttemptId?: string;
  /** The moves into `SENT` (FIX-ENG-002 review m1): why delivery was permitted; never a claimed consent. */
  readonly consentBasis?: 'RECORDED_CONSENT' | 'NOT_REQUIRED';
  /** Every move into `FAILED_FINAL`: why (decision D-7). */
  readonly finalReason?: FinalReason;
  /** `abandonRetry`: which recheck refused (decision D-8). */
  readonly eligibilityReason?: EligibilityReason;
  /**
   * Every move into `FAILED_FINAL` says whether a person is flagged (decision D-10, OD-W7-18,
   * OD-W7-19): `true` for every final failure except a promotional notice refused by the recheck
   * (FIX-ENG-007 D-8: a person said no, the policy is undecided or the channel is off, none of which
   * is a communication failure).
   */
  readonly escalate?: boolean;
  /** `scheduleRetry` (review m6): the retry configuration the decision used. */
  readonly retryPolicy?: {
    readonly policyName: string;
    readonly policyVersion: number;
    readonly maxAttempts: number;
  };
}

/** The first check of every operation: a pair the table does not hold is refused, nothing is written. */
export function moveTarget<State extends string, Operation extends string>(
  machine: MachineDefinition<State, Operation>,
  from: State,
  operation: Operation,
): State {
  const to = targetOf(machine, from, operation);
  if (to === undefined) {
    throw new AppError(ENGAGEMENT_INVALID_STATE_TRANSITION, {
      details: { aggregate: machine.aggregate, from, operation },
    });
  }
  return to;
}

export const PRECONDITIONS = Object.freeze([
  'NO_ATTEMPT',
  'NO_OPEN_ATTEMPT',
  'NOT_FIRST_ATTEMPT',
  'NO_EARLIER_ATTEMPT',
  'EARLIER_ATTEMPT_NOT_TRANSIENT',
  'OUTCOME_PENDING',
  'OUTCOME_UNRESOLVED',
  'OUTCOME_NOT_DELIVERED',
  'OUTCOME_NOT_FAILED',
  'FAILURE_PERMANENT',
  'RETRY_POLICY_UNCONFIGURED',
  'RETRY_BUDGET_EXHAUSTED',
  'RETRY_STILL_ALLOWED',
  'STILL_ELIGIBLE',
] as const);
export type Precondition = (typeof PRECONDITIONS)[number];

export function precondition(name: Precondition): AppError {
  return new AppError(ENGAGEMENT_PRECONDITION_NOT_MET, { details: { precondition: name } });
}

/** Callers pass loaded aggregates; anything else is a programming error (the `TypeError` pattern). */
export function assertNotification(
  value: unknown,
  operation: string,
): asserts value is Notification {
  assertThat(isRecord(value), operation, 'notification', 'a loaded notification');
  const n = value as Record<string, unknown>;
  assertThat(isUuid(n.id), operation, 'notification.id', 'a lowercase uuid');
  assertThat(isVersionNumber(n.version), operation, 'notification.version', 'a version');
  assertThat(isNotificationState(n.state), operation, 'notification.state', 'a known state');
  assertThat(isDeliveryChannel(n.channel), operation, 'notification.channel', 'IN_APP or EMAIL');
  assertThat(isUuid(n.recipientUserId), operation, 'notification.recipientUserId', 'a uuid');
  assertThat(isUuid(n.templateVersionId), operation, 'notification.templateVersionId', 'a uuid');
}

export function assertReview(value: unknown, operation: string): asserts value is Review {
  assertThat(isRecord(value), operation, 'review', 'a loaded review');
  const r = value as Record<string, unknown>;
  assertThat(isUuid(r.id), operation, 'review.id', 'a lowercase uuid');
  assertThat(isVersionNumber(r.version), operation, 'review.version', 'a version');
  assertThat(isReviewState(r.state), operation, 'review.state', 'a known state');
}

export function assertReferral(value: unknown, operation: string): asserts value is Referral {
  assertThat(isRecord(value), operation, 'referral', 'a loaded referral');
  const r = value as Record<string, unknown>;
  assertThat(isUuid(r.id), operation, 'referral.id', 'a lowercase uuid');
  assertThat(isVersionNumber(r.version), operation, 'referral.version', 'a version');
  assertThat(isReferralState(r.state), operation, 'referral.state', 'a known state');
}

export function assertTemplateVersion(
  value: unknown,
  operation: string,
): asserts value is TemplateVersion {
  assertThat(isRecord(value), operation, 'templateVersion', 'a loaded template version');
  const t = value as Record<string, unknown>;
  assertThat(isUuid(t.id), operation, 'templateVersion.id', 'a lowercase uuid');
  assertThat(isDeliveryChannel(t.channel), operation, 'templateVersion.channel', 'a channel');
}

/**
 * Every delivery attempt of the notification, ordered by number. Rows of another notification, a
 * hole or a repeated number are the caller's error: the list must be the one the repository loaded.
 */
export function attemptsOf(
  notification: Notification,
  attempts: unknown,
  operation: string,
): readonly DeliveryAttempt[] {
  if (!Array.isArray(attempts)) throw new TypeError(`${operation}: attempts must be an array`);
  // `Array.from` turns a hole into undefined, which then fails (the FIX-SUP-003 M1 lesson)
  const rows = Array.from(attempts as unknown[]);
  for (const a of rows) {
    if (
      !isRecord(a) ||
      !isUuid(a.id) ||
      a.notificationId !== notification.id ||
      !isVersionNumber(a.attemptNumber) ||
      !(a.outcomeCode === null || typeof a.outcomeCode === 'string')
    ) {
      throw new TypeError(`${operation}: attempts must be delivery attempts of this notification`);
    }
  }
  const ordered = [...(rows as DeliveryAttempt[])].sort(
    (x, y) => x.attemptNumber - y.attemptNumber,
  );
  ordered.forEach((a, index) => {
    if (a.attemptNumber !== index + 1) {
      throw new TypeError(`${operation}: attempts must be numbered 1 to n without a hole`);
    }
  });
  return Object.freeze(ordered);
}

export function record(
  machine: MachineDefinition<string, string>,
  operation: string,
  subject: { readonly id: string; readonly version: number },
  from: string,
  to: string,
  extra: Partial<
    Pick<
      TransitionRecord,
      | 'deliveryAttemptId'
      | 'consentBasis'
      | 'finalReason'
      | 'eligibilityReason'
      | 'escalate'
      | 'retryPolicy'
    >
  > = {},
): TransitionRecord {
  return Object.freeze({
    aggregate: machine.aggregate,
    operation,
    aggregateId: subject.id,
    versionRead: subject.version,
    from,
    to,
    ...extra,
  });
}
