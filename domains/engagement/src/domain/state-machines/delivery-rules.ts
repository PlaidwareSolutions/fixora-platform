import { AppError } from '@fixora/platform-errors';

import type { DeliveryAttempt, Notification, TemplateVersion } from '../aggregates/model.js';
import { ENGAGEMENT_TEMPLATE_VERSION_MISMATCH } from '../errors/engagement-rule-errors.js';
import { assertThat, isRecord, isTopic, isUuid } from '../value-objects/checks.js';
import {
  type DeliveryChannel,
  type DeliveryOutcome,
  type SuppressionScope,
  isDeliveryChannel,
  isDeliveryOutcome,
  isSuppressionScope,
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
  /**
   * Every suppression of the recipient (any channel), as `listSuppressions` loads them. A suppression
   * with no scope is `ALL` (FIX-ENG-007 D-9: every writer before the unsubscribe link).
   */
  readonly suppressions: readonly {
    readonly userId: string;
    readonly channel: DeliveryChannel;
    readonly scope?: SuppressionScope;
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

/** The recipient's suppressions, each with its scope (`ALL` when absent). */
function suppressionsOf(
  value: unknown,
  notification: Notification,
  operation: string,
): readonly { readonly channel: DeliveryChannel; readonly scope: SuppressionScope }[] {
  if (!Array.isArray(value)) {
    throw new TypeError(`${operation}: facts.suppressions must be an array`);
  }
  return Array.from(value as unknown[]).map((s) => {
    if (
      !isRecord(s) ||
      !isUuid(s.userId) ||
      s.userId !== notification.recipientUserId ||
      !isDeliveryChannel(s.channel) ||
      !(s.scope === undefined || isSuppressionScope(s.scope))
    ) {
      throw new TypeError(`${operation}: facts.suppressions must be suppressions of the recipient`);
    }
    return Object.freeze({ channel: s.channel, scope: s.scope ?? ('ALL' as const) });
  });
}

/** The fact checks both rechecks share: consent with its basis, preference with its topic. */
function assertContactFacts(
  f: Record<string, unknown>,
  notification: Notification,
  operation: string,
): void {
  assertThat(
    f.consent !== undefined && f.preference !== undefined,
    operation,
    'facts',
    'consent and preference (each a fact or null)',
  );
  assertThat(
    f.quietHours === null,
    operation,
    'facts.quietHours',
    'null (no quiet-hours shape is decided, OD-W7-10)',
  );
  assertOwnFact(f.consent, notification, operation, 'facts.consent', 'granted');
  if (f.consent !== null) {
    const c = f.consent as Record<string, unknown>;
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
}

/**
 * FIX-CON-013 Part 3: the one notice that a person's own switch does not stop. It warns every administrator of
 * a company that somebody asked for the setup that decides where its pay goes, so one administrator cannot miss
 * it because the choice was never made or was switched off. Taken for test money under the part-owner's standing
 * instruction; whether any notice is essential is still the owner's to decide (OD-W7-12), before live keys.
 */
const SENT_WHATEVER_THE_PREFERENCE = 'PAYEE_SETUP_REQUESTED';

/**
 * Invariant 2 with the requirement's fail-closed rule: no notice is treated as essential while
 * OD-W7-12 and OD-W7-18 are open, except the one type named above, so every move into `SENT` needs
 * no suppression of the recipient on the channel, granted consent and an enabled preference. A suppression counts whatever its
 * `effectiveAt`: no lift exists (OD-ENG-001-03). No external message is sent without a quiet-hours
 * configuration, and none exists (OD-W7-10): an `EMAIL` send is refused; `IN_APP` is not held.
 * There is no input that skips a check. The one type named above skips the preference only: a suppression, a
 * refused consent and a closed or suspended account stop it like any other.
 */
export function deliveryEligibility(
  notification: Notification,
  facts: unknown,
  operation: string,
): Eligibility {
  assertThat(isRecord(facts), operation, 'facts', 'the delivery facts');
  // FIX-ENG-007 D-4: a promotional notice is never decided by the transactional rule (it would
  // accept the in-app NOT_REQUIRED basis)
  assertThat(
    (notification as { readonly messageClass?: unknown }).messageClass !== 'PROMOTIONAL',
    operation,
    'notification.messageClass',
    'TRANSACTIONAL (a promotional notice has its own recheck)',
  );
  const f = facts as Record<string, unknown>;
  // FIX-ENG-002 D-8 (OD-W7-10) and review m1: the facts are the recipient's own, with their basis
  assertContactFacts(f, notification, operation);
  const suppressions = suppressionsOf(f.suppressions, notification, operation);
  const consent = f.consent as ConsentFact | null;
  const preference = f.preference as PreferenceFact | null;

  // FIX-ENG-007 D-9: a MARKETING suppression never stops a service notice
  if (suppressions.some((s) => s.channel === notification.channel && s.scope === 'ALL')) {
    return Object.freeze({ eligible: false, reason: 'SUPPRESSED' });
  }
  if (consent?.granted !== true) {
    return Object.freeze({ eligible: false, reason: 'CONSENT_NOT_GRANTED' });
  }
  if (
    preference?.enabled !== true &&
    notification.notificationType !== SENT_WHATEVER_THE_PREFERENCE
  ) {
    return Object.freeze({ eligible: false, reason: 'PREFERENCE_NOT_ENABLED' });
  }
  if (notification.channel !== 'IN_APP') {
    // OD-W7-10: no quiet-hours configuration exists, so no external message is sent
    return Object.freeze({ eligible: false, reason: 'QUIET_HOURS_UNCONFIGURED' });
  }
  return Object.freeze({ eligible: true });
}

// the promotional recheck (FIX-ENG-007 plan D-4; Constitution section 24) -------------------------

/**
 * FIX-ENG-007 D-12: the promotional delivery mode the composition runs under. `OFF` (the default
 * everywhere) refuses every promotional notice; `TEST` (never in production) and `LIVE` (refused at
 * start while the switch-on record is `null`) let the recheck go on.
 */
export const PROMOTIONAL_DELIVERY_MODES = Object.freeze(['OFF', 'TEST', 'LIVE'] as const);
export type PromotionalDeliveryMode = (typeof PROMOTIONAL_DELIVERY_MODES)[number];

/**
 * The promotional contact policy's decision record (OD-W9-05, specification section 14): a
 * versioned Trust & Risk policy with founder values. None exists: the only port implementation
 * answers `null`, which refuses every promotional notice (the register's placeholder).
 */
export interface PromotionalPolicyDecision {
  readonly policyName: string;
  readonly policyVersion: number;
  readonly decision: 'PERMIT' | 'DENY';
  readonly reasonCodes: readonly string[];
  readonly evaluatedAt: Date;
}

/** What the promotional recheck reads, at decision time (D-4). */
export interface PromotionalFacts extends DeliveryFacts {
  readonly mode: PromotionalDeliveryMode;
  /** The policy port's answer as received: a decision record, `null`, or anything else (unknown). */
  readonly policy: unknown;
}

const POLICY_NAME_FORMAT = /^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+$/;
const REASON_CODE_FORMAT = /^[A-Z][A-Z0-9_]{0,63}$/;

/** A well-formed decision record, or `undefined` (anything malformed is unknown, D-4 step 5). */
export function readPolicyDecision(value: unknown): PromotionalPolicyDecision | undefined {
  if (!isRecord(value)) return undefined;
  const { policyName, policyVersion, decision, reasonCodes, evaluatedAt } = value;
  if (
    typeof policyName !== 'string' ||
    policyName.length > 128 ||
    !POLICY_NAME_FORMAT.test(policyName) ||
    typeof policyVersion !== 'number' ||
    !Number.isSafeInteger(policyVersion) ||
    policyVersion < 1 ||
    (decision !== 'PERMIT' && decision !== 'DENY') ||
    !Array.isArray(reasonCodes) ||
    !Array.from(reasonCodes as unknown[]).every(
      (code) => typeof code === 'string' && REASON_CODE_FORMAT.test(code),
    ) ||
    !(evaluatedAt instanceof Date) ||
    !Number.isFinite(evaluatedAt.getTime())
  ) {
    return undefined;
  }
  return Object.freeze({
    policyName,
    policyVersion,
    decision,
    reasonCodes: Object.freeze([...(reasonCodes as string[])]),
    evaluatedAt,
  });
}

/**
 * FIX-ENG-007 D-4 (Constitution section 24: the recheck immediately before promotional delivery;
 * the requirement's "any uncertainty suppresses"). In this order, the first refusal wins:
 * 1. the delivery mode (`OFF` refuses, before any fact is needed);
 * 2. a suppression of the recipient on the channel, scope `ALL` or `MARKETING`;
 * 3. the marketing consent, `GRANTED` as a recorded consent only (`NOT_REQUIRED` never permits a
 *    promotional notice);
 * 4. the `marketing` preference on the channel, enabled;
 * 5. the promotional contact policy (OD-W9-05): `null` undecided, `DENY` denied, malformed unknown;
 * 6. on `EMAIL`, the unchanged OD-W7-10 quiet-hours check.
 * Pure: no clock, no database. There is no input that skips a check.
 */
export function promotionalEligibility(
  notification: Notification,
  facts: unknown,
  operation: string,
): Eligibility {
  assertThat(
    notification.messageClass === 'PROMOTIONAL',
    operation,
    'notification',
    'a promotional notice (D-13: the transactional rule is deliveryEligibility)',
  );
  assertThat(isRecord(facts), operation, 'facts', 'the promotional facts');
  const f = facts as Record<string, unknown>;
  assertThat(
    (PROMOTIONAL_DELIVERY_MODES as readonly unknown[]).includes(f.mode),
    operation,
    'facts.mode',
    'OFF, TEST or LIVE',
  );
  if (f.mode === 'OFF')
    return Object.freeze({ eligible: false, reason: 'PROMOTIONAL_DELIVERY_OFF' });
  assertThat(f.policy !== undefined, operation, 'facts.policy', 'the policy answer (null allowed)');
  assertContactFacts(f, notification, operation);
  const suppressions = suppressionsOf(f.suppressions, notification, operation);
  const consent = f.consent as ConsentFact | null;
  const preference = f.preference as PreferenceFact | null;
  if (suppressions.some((s) => s.channel === notification.channel)) {
    return Object.freeze({ eligible: false, reason: 'SUPPRESSED' });
  }
  if (consent?.granted !== true || consent.basis !== 'RECORDED_CONSENT') {
    return Object.freeze({ eligible: false, reason: 'CONSENT_NOT_GRANTED' });
  }
  if (preference?.enabled !== true) {
    return Object.freeze({ eligible: false, reason: 'PREFERENCE_NOT_ENABLED' });
  }
  if (f.policy === null) {
    return Object.freeze({ eligible: false, reason: 'PROMOTIONAL_POLICY_UNDECIDED' });
  }
  const decision = readPolicyDecision(f.policy);
  if (decision === undefined) {
    return Object.freeze({ eligible: false, reason: 'PROMOTIONAL_POLICY_UNKNOWN' });
  }
  if (decision.decision !== 'PERMIT') {
    return Object.freeze({ eligible: false, reason: 'PROMOTIONAL_POLICY_DENIED' });
  }
  if (notification.channel !== 'IN_APP') {
    // OD-W7-10: no quiet-hours configuration exists, so no external message is sent
    return Object.freeze({ eligible: false, reason: 'QUIET_HOURS_UNCONFIGURED' });
  }
  return Object.freeze({ eligible: true });
}

/**
 * The recheck of a notice: the promotional rule for a promotional notice, the transactional rule
 * otherwise (D-13: transactional notices keep `deliveryEligibility` exactly).
 */
export function eligibilityOf(
  notification: Notification,
  facts: unknown,
  operation: string,
): Eligibility {
  return notification.messageClass === 'PROMOTIONAL'
    ? promotionalEligibility(notification, facts, operation)
    : deliveryEligibility(notification, facts, operation);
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
