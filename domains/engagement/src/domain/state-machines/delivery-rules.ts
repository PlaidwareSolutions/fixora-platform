import { AppError } from '@fixora/platform-errors';

import type { DeliveryAttempt, Notification, TemplateVersion } from '../aggregates/model.js';
import { ENGAGEMENT_TEMPLATE_VERSION_MISMATCH } from '../errors/engagement-rule-errors.js';
import { assertThat, isRecord, isTopic, isUuid } from '../value-objects/checks.js';
import {
  type DeliveryChannel,
  type DeliveryOutcome,
  isDeliveryChannel,
  isDeliveryOutcome,
} from '../value-objects/vocabulary.js';
import {
  type EligibilityReason,
  type FinalReason,
  assertTemplateVersion,
  precondition,
} from './common.js';

/**
 * The delivery rules of FIX-ENG-003 (plan sections 4 and 5): what an outcome means (D-5), the
 * recheck before delivery (invariants 1 and 2, D-8, D-9), the template version of a send
 * (invariant 4, D-14) and the retry rule (D-7). Pure functions of their inputs; no clock, no
 * database, no provider. No rule reads a provider reference (invariant 5, D-15).
 */

// outcomes (decision D-5; specification section 17) ----------------------------------------------

/**
 * What one attempt's recorded outcome means (decision D-5, review M1):
 * - `OPEN`: no outcome recorded (`outcomeCode` null). A timeout, a lost answer or an answer not yet
 *   received leaves the attempt open, so a later provider fact can still be recorded on it (the
 *   outcome column is written once, migration 0059).
 * - `DELIVERED`: exactly `DELIVERED`.
 * - `FAILED`: `FAILED_TRANSIENT` or `FAILED_PERMANENT`.
 * - `UNRESOLVED`: `UNKNOWN`, or any code outside the vocabulary: a terminal provider answer that can
 *   never be mapped. A dead end for that attempt: never delivered, never failed; it reaches a person.
 */
export type OutcomeClass = 'OPEN' | 'DELIVERED' | 'FAILED' | 'UNRESOLVED';

/** Total: every value maps to a class and nothing throws (invariant 3, D-16). */
export function classifyOutcome(code: unknown): OutcomeClass {
  if (code === null) return 'OPEN';
  if (!isDeliveryOutcome(code)) return 'UNRESOLVED';
  const outcome: DeliveryOutcome = code;
  if (outcome === 'DELIVERED') return 'DELIVERED';
  if (outcome === 'FAILED_TRANSIENT' || outcome === 'FAILED_PERMANENT') return 'FAILED';
  return 'UNRESOLVED';
}

/** Only a transient failure may be retried (decision D-7). */
export const isRetryableOutcome = (code: unknown): boolean => code === 'FAILED_TRANSIENT';

export function latestAttempt(attempts: readonly DeliveryAttempt[]): DeliveryAttempt | undefined {
  return attempts[attempts.length - 1];
}

// the recheck before delivery (invariants 1 and 2; decisions D-8, D-9) --------------------------

/**
 * Current consent, read live from Customer & Identity at decision time (invariant 1). What consent
 * covers transactional messaging is counsel's (OD-W7-12); `granted: null` means unknown and refuses.
 */
export interface ConsentFact {
  readonly source: 'CUSTOMER_IDENTITY';
  readonly userId: string;
  readonly channel: DeliveryChannel;
  readonly granted: boolean | null;
  /**
   * FIX-ENG-002 review m1 (OD-ENG-002-01): WHY delivery is permitted, present exactly when `granted`
   * is true. `RECORDED_CONSENT`: a consent the person gave; `NOT_REQUIRED`: Customer & Identity
   * answered that no consent record is required (the in-app basis). Carried into the send's
   * transition record, so no event or audit row ever claims a consent nobody gave.
   */
  readonly basis: ConsentBasis | null;
}

export const CONSENT_BASES = Object.freeze(['RECORDED_CONSENT', 'NOT_REQUIRED'] as const);
export type ConsentBasis = (typeof CONSENT_BASES)[number];

/**
 * The recipient's current communication preference for the notice's topic, read live from Customer
 * & Identity (never the Engagement projection, invariant 1). `enabled: null` means no row: off
 * (the OD-W7-12 placeholder "every preference defaults to off where it is not essential").
 */
export interface PreferenceFact {
  readonly source: 'CUSTOMER_IDENTITY';
  readonly userId: string;
  readonly channel: DeliveryChannel;
  readonly topic: string;
  readonly enabled: boolean | null;
}

/**
 * The quiet-hours configuration of an external channel (OD-W7-10; FIX-ENG-002 plan D-8). Its shape
 * (whose time zone, which window, which channels) is part of what OD-W7-10 decides, so no shape
 * exists yet: the type admits no value and the only input the rule accepts is `null`. The
 * requirement that decides OD-W7-10 widens this type and adds the evaluator.
 */
export interface QuietHoursConfiguration {
  /** No shape is decided: no value of this type can exist without a cast. */
  readonly undecided: never;
}

export interface DeliveryFacts {
  readonly consent: ConsentFact | null;
  readonly preference: PreferenceFact | null;
  /** Every suppression of the recipient (any channel), as `listSuppressions` loads them. */
  readonly suppressions: readonly {
    readonly userId: string;
    readonly channel: DeliveryChannel;
  }[];
  /**
   * FIX-ENG-002 D-8: the quiet-hours configuration read at decision time; `null` while OD-W7-10 is
   * undecided, which refuses every external send.
   */
  readonly quietHours: QuietHoursConfiguration | null;
}

export type Eligibility =
  { readonly eligible: true } | { readonly eligible: false; readonly reason: EligibilityReason };

/** A fact must be Customer & Identity's and name the notification's own recipient and channel. */
function assertOwnFact(
  fact: unknown,
  notification: Notification,
  operation: string,
  field: string,
  flag: string,
): void {
  if (fact === null) return;
  assertThat(isRecord(fact), operation, field, 'a fact or null');
  const f = fact as Record<string, unknown>;
  // invariant 1: the canonical record, never a projection or any other copy
  assertThat(f.source === 'CUSTOMER_IDENTITY', operation, `${field}.source`, 'CUSTOMER_IDENTITY');
  // never broaden contact eligibility: a fact of another user or channel is never used
  assertThat(
    f.userId === notification.recipientUserId,
    operation,
    `${field}.userId`,
    "the notification's recipient",
  );
  assertThat(
    f.channel === notification.channel,
    operation,
    `${field}.channel`,
    "the notification's channel",
  );
  assertThat(
    f[flag] === null || typeof f[flag] === 'boolean',
    operation,
    `${field}.${flag}`,
    'a boolean or null',
  );
}

/**
 * Invariant 2 with the requirement's fail-closed rule: no notice is treated as essential while
 * OD-W7-12 and OD-W7-18 are open, so every move into `SENT` needs no suppression of the recipient
 * on the channel, granted consent and an enabled preference. A suppression counts whatever its
 * `effectiveAt`: no lift exists (OD-ENG-001-03). No external message is sent without a quiet-hours
 * configuration, and none exists (OD-W7-10): an `EMAIL` send is refused; `IN_APP` is not held.
 * There is no input that skips a check.
 */
export function deliveryEligibility(
  notification: Notification,
  facts: unknown,
  operation: string,
): Eligibility {
  assertThat(isRecord(facts), operation, 'facts', 'the delivery facts');
  const f = facts as Record<string, unknown>;
  assertThat(
    f.consent !== undefined && f.preference !== undefined,
    operation,
    'facts',
    'consent and preference (each a fact or null)',
  );
  // FIX-ENG-002 D-8 (OD-W7-10): the input exists, and no shape is decided, so only null is accepted
  assertThat(
    f.quietHours === null,
    operation,
    'facts.quietHours',
    'null (no quiet-hours shape is decided, OD-W7-10)',
  );
  assertOwnFact(f.consent, notification, operation, 'facts.consent', 'granted');
  if (f.consent !== null) {
    const c = f.consent as Record<string, unknown>;
    // review m1: a basis exactly when delivery is permitted, and only a known one
    assertThat(
      c.granted === true
        ? (CONSENT_BASES as readonly unknown[]).includes(c.basis)
        : c.basis === null,
      operation,
      'facts.consent.basis',
      'RECORDED_CONSENT or NOT_REQUIRED when granted, null otherwise',
    );
  }
  assertOwnFact(f.preference, notification, operation, 'facts.preference', 'enabled');
  if (f.preference !== null) {
    const topic = (f.preference as Record<string, unknown>).topic;
    assertThat(isTopic(topic), operation, 'facts.preference.topic', 'a topic key');
  }
  if (!Array.isArray(f.suppressions)) {
    throw new TypeError(`${operation}: facts.suppressions must be an array`);
  }
  const suppressions = Array.from(f.suppressions as unknown[]);
  for (const s of suppressions) {
    if (
      !isRecord(s) ||
      !isUuid(s.userId) ||
      s.userId !== notification.recipientUserId ||
      !isDeliveryChannel(s.channel)
    ) {
      throw new TypeError(`${operation}: facts.suppressions must be suppressions of the recipient`);
    }
  }
  const consent = f.consent as ConsentFact | null;
  const preference = f.preference as PreferenceFact | null;

  if (
    suppressions.some((s) => (s as { readonly channel: string }).channel === notification.channel)
  ) {
    return Object.freeze({ eligible: false, reason: 'SUPPRESSED' });
  }
  if (consent?.granted !== true) {
    return Object.freeze({ eligible: false, reason: 'CONSENT_NOT_GRANTED' });
  }
  if (preference?.enabled !== true) {
    return Object.freeze({ eligible: false, reason: 'PREFERENCE_NOT_ENABLED' });
  }
  if (notification.channel !== 'IN_APP') {
    // OD-W7-10: no quiet-hours configuration exists, so no external message is sent
    return Object.freeze({ eligible: false, reason: 'QUIET_HOURS_UNCONFIGURED' });
  }
  return Object.freeze({ eligible: true });
}

// the template version of a send (invariant 4; decision D-14) -----------------------------------

export function requireOwnTemplateVersion(
  notification: Notification,
  templateVersion: unknown,
  operation: string,
): TemplateVersion {
  assertTemplateVersion(templateVersion, operation);
  if (
    templateVersion.id !== notification.templateVersionId ||
    templateVersion.channel !== notification.channel
  ) {
    throw new AppError(ENGAGEMENT_TEMPLATE_VERSION_MISMATCH);
  }
  return templateVersion;
}

// retry (decision D-7) --------------------------------------------------------------------------

/**
 * The retry budget, engineering configuration FIX-ENG-004 binds with its job: no number is chosen
 * here. `maxAttempts` counts every attempt, the first included.
 */
export interface RetryPolicy {
  readonly policyName: string;
  readonly policyVersion: number;
  readonly maxAttempts: number;
}

/** The policy-name format of `@fixora/platform-policy` (lowercase dotted segments, at most 128). */
const POLICY_NAME = /^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+$/;

/**
 * A missing or malformed policy is no policy: no retry (fail closed, less contact). `maxAttempts`
 * must be a positive safe integer; no upper cap is chosen here (review m6): validating the
 * configuration's values, a cap included, is FIX-ENG-004's, which binds it with its job.
 */
export function readRetryPolicy(value: unknown): RetryPolicy | null {
  if (!isRecord(value)) return null;
  const { policyName, policyVersion, maxAttempts } = value;
  if (
    typeof policyName !== 'string' ||
    policyName.length > 128 ||
    !POLICY_NAME.test(policyName) ||
    typeof policyVersion !== 'number' ||
    !Number.isSafeInteger(policyVersion) ||
    policyVersion < 1 ||
    typeof maxAttempts !== 'number' ||
    !Number.isSafeInteger(maxAttempts) ||
    maxAttempts < 1
  ) {
    return null;
  }
  return Object.freeze({ policyName, policyVersion, maxAttempts });
}

export type FailureStep =
  | { readonly operation: 'scheduleRetry' }
  | {
      readonly operation: 'failNotification';
      /** `NOT_ELIGIBLE` is `abandonRetry`'s, at the retry (decision D-7). */
      readonly reason: Exclude<FinalReason, 'NOT_ELIGIBLE'>;
    };

/**
 * The one move due for a `FAILED` notification (decision D-7): a retry exactly when the latest
 * attempt failed transiently, a policy is configured and fewer than `maxAttempts` attempts exist;
 * otherwise the final failure with its reason. `scheduleRetry` and `failNotification` both call it,
 * so neither can be taken when the other is due.
 */
export function failureStepOf(
  attempts: readonly DeliveryAttempt[],
  retryPolicy: unknown,
): FailureStep {
  const latest = latestAttempt(attempts);
  if (latest === undefined) throw precondition('NO_ATTEMPT');
  if (classifyOutcome(latest.outcomeCode) !== 'FAILED') throw precondition('OUTCOME_NOT_FAILED');
  if (!isRetryableOutcome(latest.outcomeCode)) {
    return Object.freeze({ operation: 'failNotification', reason: 'FAILURE_PERMANENT' });
  }
  const policy = readRetryPolicy(retryPolicy);
  if (policy === null) {
    return Object.freeze({ operation: 'failNotification', reason: 'RETRY_POLICY_UNCONFIGURED' });
  }
  if (attempts.length >= policy.maxAttempts) {
    return Object.freeze({ operation: 'failNotification', reason: 'RETRY_BUDGET_EXHAUSTED' });
  }
  return Object.freeze({ operation: 'scheduleRetry' });
}
