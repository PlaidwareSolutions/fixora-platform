import { AppError } from '@fixora/platform-errors';

import type {
  Dispute,
  DisputeCheck,
  DisputeReport,
  Payment,
  Payout,
  PayoutChange,
  Refund,
} from '../aggregates/model.js';
import {
  COMMERCE_PAYOUT_NOT_ELIGIBLE,
  COMMERCE_PROVIDER_FACT_REQUIRED,
} from '../errors/commerce-rule-errors.js';
import {
  assertThat,
  isDate,
  isPolicyName,
  isRecord,
  isVersionNumber,
} from '../value-objects/checks.js';
import {
  ALREADY_APPLIED,
  type AlreadyApplied,
  type EstablishedFact,
  type TransitionRecord,
  assertInstant,
  assertOwnRows,
  assertPayment,
  assertPayout,
  moveTarget,
  onProviderPath,
  precondition,
  record,
  reportedAmount,
  requireFact,
  requireFactAmount,
  requireRecordedAsk,
  requirePerson,
  requireState,
  sameAsRecorded,
} from './common.js';
import { mintChange } from './changes.js';
import { disputeStands, isHeldByCheck } from './dispute-result.js';
import { PAYOUT_MACHINE, type PayoutOperation } from './transitions.js';

/**
 * COMMERCE-ONLY. The `Payout` operations of FIX-COM-003 (plan section 3) and invariant 5's
 * eligibility (decision D-11). Pure: each returns the change to save under the version it read and
 * one transition record, or throws and nothing is written.
 */

/**
 * The payout release rule (OD-W6-07; FD-10): versioned governed configuration (ADR-0010) the caller
 * reads and passes in. None exists today, so nothing is eligible: no window, sign-off requirement or
 * default is assumed. PROVISIONAL (review m5): OD-W6-07 and FD-10 are undecided, including what the
 * review period runs from; this reading takes the completion instant, and the shape is replaced when
 * they are decided.
 */
export interface PayoutReleaseRule {
  readonly policyName: string;
  readonly policyVersion: number;
  readonly requireCustomerSignoff: boolean;
  /** Whole seconds after completion before a payout may be eligible; zero is a value, not a default. */
  readonly reviewPeriodSeconds: number;
}

/**
 * The inputs of invariant 5 the caller reads. Each is `null` when it could not be read, and an
 * unknown input is never eligible.
 */
export interface PayoutEligibilityFacts {
  /** Commerce's own records of the payout's payment. */
  readonly paymentRecords: {
    readonly payment: Payment;
    /** The refunds that took money or may still take it: not one that provably took none (G-COM-005-28). */
    readonly refunds: readonly Refund[];
    readonly disputes: readonly Dispute[];
    /**
     * G-COM-005-2: the provider reported a dispute of this payment's capture that nobody has dealt
     * with: not joined to the payment yet, or refused and still with a person (its item is open).
     */
    readonly disputeReported: boolean;
    /** Every dispute report held for the payment (the ended-dispute amendment, 2026-12-24). */
    readonly disputeReports: readonly DisputeReport[];
    /** The latest staff check of the payment's disputes at the provider, if any (G-COM-005-5). */
    readonly disputeCheck: DisputeCheck | null;
  } | null;
  /** Service Execution's completion fact (`WORK_COMPLETED`), never a work-order state (invariant 4). */
  readonly workCompletion: { readonly completedAt: Date } | 'NOT_COMPLETED' | null;
  /** Service Execution's sign-off fact (`CUSTOMER_SIGNED_OFF`). */
  readonly customerSignoff: { readonly signedOffAt: Date } | 'NOT_SIGNED_OFF' | null;
  /** Trust & Risk: whether a claim on the job is open. */
  readonly claimOpen: boolean | null;
  /** Trust & Risk: whether a risk hold blocks the payee or the job. */
  readonly riskHold: boolean | null;
  /** Whether the payee (the contractor company, FD-11) can be paid. */
  readonly payeeActive: boolean | null;
}

/** The reasons a payout is not eligible, in the fixed order they are reported. */
export const ELIGIBILITY_REASONS = Object.freeze([
  'RELEASE_RULE_UNCONFIGURED',
  'PAYMENT_RECORDS_UNKNOWN',
  'PAYMENT_NOT_CAPTURED',
  'REFUND_RECORDED',
  'DISPUTE_RECORDED',
  'WORK_COMPLETION_UNKNOWN',
  'WORK_NOT_COMPLETED',
  'REVIEW_PERIOD_NOT_ELAPSED',
  'SIGNOFF_UNKNOWN',
  'SIGNOFF_MISSING',
  'CLAIM_STATUS_UNKNOWN',
  'CLAIM_OPEN',
  'RISK_HOLD_UNKNOWN',
  'RISK_HOLD_ACTIVE',
  'PAYEE_STATUS_UNKNOWN',
  'PAYEE_NOT_ACTIVE',
] as const);
export type EligibilityReason = (typeof ELIGIBILITY_REASONS)[number];

export interface EligibilityResult {
  readonly eligible: boolean;
  readonly reasons: readonly EligibilityReason[];
  /** The rule version applied, for the caller's audit; `null` when none was usable. */
  readonly rule: { readonly policyName: string; readonly policyVersion: number } | null;
}

/** A usable rule, or `null`: missing or malformed is "not configured", never a default. */
export function usableReleaseRule(rule: unknown): PayoutReleaseRule | null {
  if (!isRecord(rule)) return null;
  const { policyName, policyVersion, requireCustomerSignoff, reviewPeriodSeconds } = rule;
  if (!isPolicyName(policyName) || !isVersionNumber(policyVersion)) return null;
  if (typeof requireCustomerSignoff !== 'boolean') return null;
  if (
    typeof reviewPeriodSeconds !== 'number' ||
    !Number.isSafeInteger(reviewPeriodSeconds) ||
    reviewPeriodSeconds < 0
  ) {
    return null;
  }
  return Object.freeze({ policyName, policyVersion, requireCustomerSignoff, reviewPeriodSeconds });
}

const MILLISECONDS_PER_SECOND = 1000;

/**
 * Invariant 5 (decision D-11): eligible only when the release rule is configured and every input is
 * known and favourable. Pure; the reasons are listed in `ELIGIBILITY_REASONS` order.
 */
export function evaluatePayoutEligibility(
  payout: Payout,
  facts: PayoutEligibilityFacts,
  rule: unknown,
  now: Date,
): EligibilityResult {
  const operation = 'evaluatePayoutEligibility';
  assertPayout(payout, operation);
  assertThat(isRecord(facts), operation, 'facts', 'an object');
  assertInstant(now, operation, 'now');
  const reasons = new Set<EligibilityReason>();
  const usable = usableReleaseRule(rule);
  if (usable === null) reasons.add('RELEASE_RULE_UNCONFIGURED');

  const records = facts.paymentRecords;
  if (records === null) {
    reasons.add('PAYMENT_RECORDS_UNKNOWN');
  } else {
    assertThat(isRecord(records), operation, 'facts.paymentRecords', 'an object or null');
    assertPayment(records.payment, operation);
    if (records.payment.id !== payout.paymentId) {
      throw new TypeError(`${operation}: facts.paymentRecords must be the payout's own payment`);
    }
    assertOwnRows(records.refunds, records.payment, operation, 'facts.paymentRecords.refunds');
    assertOwnRows(records.disputes, records.payment, operation, 'facts.paymentRecords.disputes');
    // a refund changes what the share should be, and its apportionment is undecided (OD-W6-06)
    if (records.refunds.length > 0) reasons.add('REFUND_RECORDED');
    assertThat(
      typeof records.disputeReported === 'boolean',
      operation,
      'facts.paymentRecords.disputeReported',
      'a boolean',
    );
    assertThat(
      Array.isArray(records.disputeReports),
      operation,
      'facts.paymentRecords.disputeReports',
      'a list',
    );
    assertThat(
      records.disputeCheck === null || isRecord(records.disputeCheck),
      operation,
      'facts.paymentRecords.disputeCheck',
      'an object or null',
    );
    // amendment 2026-12-24 (test money): a dispute the homeowner lost refuses nothing, and its
    // payment, still `DISPUTED`, counts as captured. `disputeReports` holds every report that
    // `disputeReported` counts, which is also true for a later report kept with the dispute
    const stands = disputeStands(
      records.payment,
      records.disputes,
      records.disputeReports,
      records.disputeCheck,
    );
    if (records.payment.state !== 'CAPTURED' && !stands) reasons.add('PAYMENT_NOT_CAPTURED');
    // a dispute that the payment cannot show, and staff asked the provider about (G-COM-005-34)
    const held = isHeldByCheck(records.payment, records.disputeReports, records.disputeCheck);
    if (((records.disputes.length > 0 || records.disputeReported) && !stands) || held) {
      reasons.add('DISPUTE_RECORDED');
    }
  }

  const completion = facts.workCompletion;
  let completedAt: Date | undefined;
  if (completion === null) reasons.add('WORK_COMPLETION_UNKNOWN');
  else if (completion === 'NOT_COMPLETED') reasons.add('WORK_NOT_COMPLETED');
  else {
    assertThat(
      isRecord(completion) && isDate(completion.completedAt),
      operation,
      'facts.workCompletion',
      'a completion fact, NOT_COMPLETED or null',
    );
    completedAt = completion.completedAt;
  }
  if (usable !== null && completedAt !== undefined) {
    const due = completedAt.getTime() + usable.reviewPeriodSeconds * MILLISECONDS_PER_SECOND;
    if (now.getTime() < due) reasons.add('REVIEW_PERIOD_NOT_ELAPSED');
  }

  const signoff = facts.customerSignoff;
  if (signoff !== null && signoff !== 'NOT_SIGNED_OFF') {
    assertThat(
      isRecord(signoff) && isDate(signoff.signedOffAt),
      operation,
      'facts.customerSignoff',
      'a sign-off fact, NOT_SIGNED_OFF or null',
    );
  }
  if (usable?.requireCustomerSignoff === true) {
    if (signoff === null) reasons.add('SIGNOFF_UNKNOWN');
    else if (signoff === 'NOT_SIGNED_OFF') reasons.add('SIGNOFF_MISSING');
  }

  flag(facts.claimOpen, 'CLAIM_STATUS_UNKNOWN', 'CLAIM_OPEN', true, reasons, operation);
  flag(facts.riskHold, 'RISK_HOLD_UNKNOWN', 'RISK_HOLD_ACTIVE', true, reasons, operation);
  flag(facts.payeeActive, 'PAYEE_STATUS_UNKNOWN', 'PAYEE_NOT_ACTIVE', false, reasons, operation);

  const ordered = ELIGIBILITY_REASONS.filter((r) => reasons.has(r));
  return Object.freeze({
    eligible: ordered.length === 0,
    reasons: Object.freeze(ordered),
    rule:
      usable === null
        ? null
        : Object.freeze({ policyName: usable.policyName, policyVersion: usable.policyVersion }),
  });
}

function flag(
  value: unknown,
  unknown: EligibilityReason,
  adverse: EligibilityReason,
  adverseWhen: boolean,
  reasons: Set<EligibilityReason>,
  operation: string,
): void {
  if (value === null) {
    reasons.add(unknown);
    return;
  }
  assertThat(typeof value === 'boolean', operation, 'facts', 'booleans or null');
  if (value === adverseWhen) reasons.add(adverse);
}

/** The rule at `now`, or `COMMERCE_PAYOUT_NOT_ELIGIBLE` with the reasons. */
export function requireEligiblePayout(
  payout: Payout,
  facts: PayoutEligibilityFacts,
  rule: unknown,
  now: Date,
): EligibilityResult {
  const result = evaluatePayoutEligibility(payout, facts, rule, now);
  if (!result.eligible) {
    throw new AppError(COMMERCE_PAYOUT_NOT_ELIGIBLE, { details: { reasons: [...result.reasons] } });
  }
  return result;
}

export interface PayoutResult {
  readonly outcome: 'APPLIED';
  readonly change: PayoutChange;
  readonly transitions: readonly TransitionRecord[];
}

function move(payout: Payout, operation: PayoutOperation, fact?: EstablishedFact): PayoutResult {
  const to = moveTarget(PAYOUT_MACHINE, payout.state, operation);
  // written once, but for an earlier request that two people found to be the paid one (migration 0174)
  const writes = payout.providerPayoutReference === null || operation === 'confirmFailedPayoutPaid';
  const reference =
    fact?.providerReference !== null && fact?.providerReference !== undefined && writes
      ? { providerPayoutReference: fact.providerReference }
      : {};
  return Object.freeze({
    change: mintChange({
      id: payout.id,
      version: payout.version,
      from: payout.state,
      state: to,
      ...reference,
    }),
    outcome: 'APPLIED',
    transitions: Object.freeze([record(PAYOUT_MACHINE, operation, payout, payout.state, to, fact)]),
  });
}

export interface EligibilityInput {
  readonly facts: PayoutEligibilityFacts;
  /** The release rule version FIX-COM-002 read, or `null`: none exists today (OD-W6-07). */
  readonly rule: PayoutReleaseRule | null;
  readonly now: Date;
}

/** `EvaluatePayoutEligibility`: every input of invariant 5 known and favourable. */
export function markPayoutEligible(
  payout: Payout,
  input: EligibilityInput,
): PayoutResult & { readonly eligibility: EligibilityResult } {
  const operation = 'markPayoutEligible';
  assertPayout(payout, operation);
  assertThat(isRecord(input), operation, 'input', 'an object');
  moveTarget(PAYOUT_MACHINE, payout.state, operation);
  const eligibility = requireEligiblePayout(payout, input.facts, input.rule, input.now);
  return Object.freeze({ ...move(payout, operation), eligibility });
}

/**
 * The specification chain passes `HOLD` on the way to release (decision D-12): an eligible payout
 * is held until a person releases it (OD-W6-07 placeholder: nothing releases automatically).
 */
export function placePayoutHold(payout: Payout): PayoutResult {
  const operation = 'placePayoutHold';
  assertPayout(payout, operation);
  return move(payout, operation);
}

/**
 * `ReleasePayout`: a person only, never a job (OD-W6-07 placeholder), and eligibility re-evaluated
 * with fresh facts: a claim or hold that arrived while held keeps the payout in `HOLD`.
 */
export function requestPayoutRelease(
  payout: Payout,
  input: EligibilityInput & { readonly actor: unknown },
): PayoutResult & { readonly eligibility: EligibilityResult } {
  const operation = 'requestPayoutRelease';
  assertPayout(payout, operation);
  assertThat(isRecord(input), operation, 'input', 'an object');
  requirePerson(input.actor, operation);
  moveTarget(PAYOUT_MACHINE, payout.state, operation);
  const eligibility = requireEligiblePayout(payout, input.facts, input.rule, input.now);
  return Object.freeze({ ...move(payout, operation), eligibility });
}

/**
 * `RetryFailedPayout` (owner decision 2026-12-02, OD-COM-003-03): a person only, never a job, asks
 * again for a payout whose release failed. Eligibility is evaluated again with fresh facts, as a
 * release does. The failed attempt's provider reference is cleared: the new attempt is another
 * payout object at the provider and records its own.
 */
export function retryPayoutRelease(
  payout: Payout,
  input: EligibilityInput & { readonly actor: unknown },
): PayoutResult & { readonly eligibility: EligibilityResult } {
  const operation = 'retryPayoutRelease';
  assertPayout(payout, operation);
  assertThat(isRecord(input), operation, 'input', 'an object');
  requirePerson(input.actor, operation);
  const to = moveTarget(PAYOUT_MACHINE, payout.state, operation);
  const eligibility = requireEligiblePayout(payout, input.facts, input.rule, input.now);
  return Object.freeze({
    change: mintChange({
      id: payout.id,
      version: payout.version,
      from: payout.state,
      state: to,
      clearProviderPayoutReference: true as const,
    }),
    outcome: 'APPLIED' as const,
    transitions: Object.freeze([record(PAYOUT_MACHINE, operation, payout, payout.state, to)]),
    eligibility,
  });
}

/**
 * `StartPayoutAgain` (G-COM-005-9, rules C and D; test money): a person only, never a job, asks again
 * for a payout that is still `RELEASE_PENDING` because its last request was refused or never sent. The
 * payout keeps its state; the change moves its version, so two people at once make one request. What
 * the earlier requests must have proven is read by the command. A recorded provider reference means the
 * provider made a payout, so it refuses.
 */
export function startPayoutAgain(
  payout: Payout,
  input: EligibilityInput & { readonly actor: unknown },
): PayoutResult & { readonly eligibility: EligibilityResult } {
  const operation = 'startPayoutAgain';
  assertPayout(payout, operation);
  assertThat(isRecord(input), operation, 'input', 'an object');
  requirePerson(input.actor, operation);
  requireState(payout.state, ['RELEASE_PENDING'], operation);
  if (payout.providerPayoutReference !== null) throw precondition('EARLIER_REQUEST_UNDECIDED');
  const eligibility = requireEligiblePayout(payout, input.facts, input.rule, input.now);
  return Object.freeze({
    change: mintChange({
      id: payout.id,
      version: payout.version,
      from: payout.state,
      state: payout.state,
    }),
    outcome: 'APPLIED' as const,
    transitions: Object.freeze([]),
    eligibility,
  });
}

/**
 * The payout states in which a repeated fact of each operation is already applied (second review
 * m-2): a release confirmed again once released or paid, a payment confirmed again once paid, a
 * decline repeated once failed.
 */
type ProviderOperation =
  | 'confirmPayoutRelease'
  | 'failPayoutRelease'
  | 'confirmPayoutPaid'
  | 'failReleasedPayout'
  | 'failPaidPayout'
  | 'confirmFailedPayoutPaid';
const APPLIED_IN: Readonly<Record<ProviderOperation, readonly string[]>> = Object.freeze({
  confirmPayoutRelease: Object.freeze(['RELEASED', 'PAID']),
  failPayoutRelease: Object.freeze(['FAILED']),
  confirmPayoutPaid: Object.freeze(['PAID']),
  failReleasedPayout: Object.freeze(['FAILED']),
  failPaidPayout: Object.freeze(['FAILED']),
  confirmFailedPayoutPaid: Object.freeze(['PAID']),
});

function providerMove(
  payout: Payout,
  operation: ProviderOperation,
  required: 'CONFIRMED' | 'DECLINED',
  input: ProviderMoveInput,
  subject: 'PAYOUT_RELEASE' | 'PAYOUT_PAID' = operation === 'confirmPayoutRelease' ||
  operation === 'failPayoutRelease'
    ? 'PAYOUT_RELEASE'
    : 'PAYOUT_PAID',
): PayoutResult | AlreadyApplied {
  assertPayout(payout, operation);
  assertThat(isRecord(input), operation, 'input', 'an object');
  return onProviderPath(() => {
    const fact = requireFact(input.fact, required, operation, subject, {
      confirmer: input.confirmer,
      askedUnder: input.askedUnder,
    });
    // review A1: every fact here is joined to its ask (requireFact); a confirmation's ask is the payout's
    if (required === 'CONFIRMED') {
      requireRecordedAsk(fact, payout.amount);
    }
    if (APPLIED_IN[operation].includes(payout.state)) {
      const same =
        required === 'DECLINED' ||
        sameAsRecorded(
          { providerReference: payout.providerPayoutReference, amount: payout.amount },
          fact,
          reportedAmount(fact),
        );
      if (same) return ALREADY_APPLIED;
    }
    moveTarget(PAYOUT_MACHINE, payout.state, operation);
    // review M1: a confirmation must report the amount paid out, equal to the payout's
    if (required === 'CONFIRMED') requireFactAmount(fact, payout.amount);
    // review m3: a fact about another payout object than the one recorded is not this payout's. Only two
    // people's check of an earlier request replaces it
    if (
      operation !== 'confirmFailedPayoutPaid' &&
      fact.providerReference !== null &&
      payout.providerPayoutReference !== null &&
      fact.providerReference !== payout.providerPayoutReference
    ) {
      throw precondition('PROVIDER_REFERENCE_MISMATCH');
    }
    return move(payout, operation, fact);
  });
}

/**
 * A payout confirmation's input (FIX-COM-006 second review): the fact; on a confirmation the
 * operation id Commerce asked under; and the person confirming a fact that settles a lost answer.
 */
export interface ProviderMoveInput {
  readonly fact: unknown;
  readonly askedUnder: string;
  readonly confirmer?: unknown;
}

/** A confirmed provider fact: the payout is released (its provider reference written once). */
export const confirmPayoutRelease = (
  payout: Payout,
  input: ProviderMoveInput,
): PayoutResult | AlreadyApplied =>
  providerMove(payout, 'confirmPayoutRelease', 'CONFIRMED', input);

/**
 * A declined provider fact: the release failed. A staff member may ask again from `FAILED`
 * (`retryPayoutRelease`; owner decision 2026-12-02).
 */
export const failPayoutRelease = (
  payout: Payout,
  input: ProviderMoveInput,
): PayoutResult | AlreadyApplied => providerMove(payout, 'failPayoutRelease', 'DECLINED', input);

/** A confirmed provider fact: the payee was paid. */
export const confirmPayoutPaid = (
  payout: Payout,
  input: ProviderMoveInput,
): PayoutResult | AlreadyApplied => providerMove(payout, 'confirmPayoutPaid', 'CONFIRMED', input);

/**
 * G-COM-002-10 (ADR-0019 PC-5, amendment 2026-12-24): the provider shows the payout paid before
 * Commerce applied its release: a paid payout was released. The caller then applies
 * `confirmPayoutPaid` with the same fact, in the same transaction.
 */
export const releasePaidPayout = (
  payout: Payout,
  input: ProviderMoveInput,
): PayoutResult | AlreadyApplied =>
  providerMove(payout, 'confirmPayoutRelease', 'CONFIRMED', input, 'PAYOUT_PAID');

/**
 * The provider reports that the payout object itself failed before Commerce applied its release
 * (the report about the payout, not about the release call): the release failed.
 */
export const failPendingPayout = (
  payout: Payout,
  input: ProviderMoveInput,
): PayoutResult | AlreadyApplied =>
  providerMove(payout, 'failPayoutRelease', 'DECLINED', input, 'PAYOUT_PAID');

/**
 * The provider reports that a released payout failed (owner decision 2026-12-02, OD-COM-003-03):
 * `RELEASED -> FAILED`, from where a staff member may ask again. A payout already `PAID` is not
 * moved by it (`failPaidPayout` is).
 */
export const failReleasedPayout = (
  payout: Payout,
  input: ProviderMoveInput,
): PayoutResult | AlreadyApplied => providerMove(payout, 'failReleasedPayout', 'DECLINED', input);

/**
 * What only the provider's own record may do, read by one person and confirmed by another
 * (FIX-COM-005 box 4). A report, or an answer that nobody confirms, never gets here.
 */
function requireConfirmedRead(input: ProviderMoveInput, operation: string): void {
  assertThat(isRecord(input), operation, 'input', 'an object');
  const fact = isRecord(input.fact) ? input.fact : {};
  const evidence = isRecord(fact.evidence) ? fact.evidence : {};
  const origin = isRecord(evidence.origin) ? evidence.origin : {};
  if (origin.kind !== 'PROVIDER_READ' || input.confirmer === undefined) {
    throw new AppError(COMMERCE_PROVIDER_FACT_REQUIRED);
  }
}

/** The provider's record shows that a payout recorded as paid failed: `PAID -> FAILED`. */
export const failPaidPayout = (
  payout: Payout,
  input: ProviderMoveInput,
): PayoutResult | AlreadyApplied => {
  requireConfirmedRead(input, 'failPaidPayout');
  return providerMove(payout, 'failPaidPayout', 'DECLINED', input);
};

/**
 * The provider's record shows that a payout recorded as failed was paid, with exactly the asked
 * amount: `FAILED -> PAID`.
 */
export const confirmFailedPayoutPaid = (
  payout: Payout,
  input: ProviderMoveInput,
): PayoutResult | AlreadyApplied => {
  requireConfirmedRead(input, 'confirmFailedPayoutPaid');
  return providerMove(payout, 'confirmFailedPayoutPaid', 'CONFIRMED', input);
};
