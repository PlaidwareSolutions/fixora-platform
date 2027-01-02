import { type Money, equals, isMoney, isPositive } from '@fixora/money';
import { AppError, isAppError } from '@fixora/platform-errors';
import {
  type PaymentFactAsk,
  type PaymentFactSubject,
  type PaymentProviderFact,
  isFixoraInitiatedSubject,
  isPaymentProviderFact,
} from '@fixora/platform-payments/facts';

import type { Payment, Payout } from '../aggregates/model.js';
import {
  COMMERCE_ACTOR_NOT_PERMITTED,
  COMMERCE_AMOUNT_NOT_ALLOWED,
  COMMERCE_INVALID_STATE_TRANSITION,
  COMMERCE_OPERATION_NOT_ALLOWED_IN_STATE,
  COMMERCE_PRECONDITION_NOT_MET,
  COMMERCE_PROVIDER_FACT_REQUIRED,
  COMMERCE_PROVIDER_OUTCOME_NOT_ESTABLISHED,
} from '../errors/commerce-rule-errors.js';
import { assertThat, isDate, isRecord, isUuid } from '../value-objects/checks.js';
import { isPaymentState, isPayoutState } from '../value-objects/vocabulary.js';
import { type MachineDefinition, targetOf } from './transitions.js';

/**
 * Helpers shared by the Commerce operations (FIX-COM-003 plan section 4). Pure: no clock, no
 * database, no other domain.
 */

/** The kinds of provider-backed source a fact may come from (decision D-5). */
export const FACT_SOURCE_KINDS = Object.freeze([
  'PROVIDER_EVENT',
  'PROVIDER_RESPONSE',
  'RECONCILIATION',
] as const);
export type FactSourceKind = (typeof FACT_SOURCE_KINDS)[number];

export const PROVIDER_OUTCOMES = Object.freeze(['CONFIRMED', 'DECLINED', 'UNKNOWN'] as const);
export type ProviderOutcome = (typeof PROVIDER_OUTCOMES)[number];

/**
 * Where a confirmed or declined outcome came from (decision D-5), bound to its evidence since the
 * FIX-COM-006 review (C6): a recorded provider event (Commerce's `provider_events` row, and the
 * provider's own event id, which must be the evidence's), the answer to Fixora's own call (the
 * operation id, which must be the evidence's), or a reconciliation item whose provider read
 * established it. Who confirms a fact that settles a lost answer is the operation's `confirmer`
 * argument (ADR-0019 PC-5a option B), never part of the source. A person's or a client's say-so
 * is none of these.
 */
export type FactSource =
  | {
      readonly kind: 'PROVIDER_EVENT';
      readonly providerEventId: string;
      readonly eventId: string;
    }
  | { readonly kind: 'PROVIDER_RESPONSE'; readonly operationId: string }
  | {
      readonly kind: 'RECONCILIATION';
      readonly reconciliationItemId: string;
    };

/**
 * ADR-0019 PC-5a option B (second review Maj1): who confirms a fact that settles a call whose
 * answer was lost. The confirmer is an actor ARGUMENT of the operation, checked as an operator (a
 * person, never a job, never the payer) or, on a payout, as a person; never taken from the source.
 */
export interface Confirmation {
  readonly confirmer: unknown;
  /**
   * Third review Maj2: the operation id Commerce asked under (its `aggregate_operations` record).
   * Required, and compared with the fact's recorded ask, for every fact about an object Fixora asked
   * for, confirmations and declines alike, before any already-applied answer.
   */
  readonly askedUnder: unknown;
  /** The payment, when the move is the payment's: its payer may not confirm. */
  readonly payment?: Payment;
}

/**
 * A provider outcome as the caller hands it to a rule (FIX-COM-006 plan D-8). `UNKNOWN` (a timeout,
 * an ambiguous answer) carries nothing and never moves a state (specification section 17). Otherwise
 * the `evidence` is the provider's statement, a fact only `@fixora/platform-payments` creates (from
 * the provider-call record, a verified webhook or a status read; ADR-0019 PC-7), and the `source`
 * names where Commerce recorded it. Outcome, time, reference and amounts are read from the evidence
 * only; a hand-built object is never a provider fact.
 */
export type ProviderFact =
  | { readonly outcome: 'UNKNOWN' }
  | { readonly evidence: PaymentProviderFact; readonly source: FactSource };

export interface EstablishedFact {
  readonly outcome: 'CONFIRMED' | 'DECLINED';
  readonly source: FactSource;
  readonly occurredAt: Date;
  readonly providerReference: string | null;
  readonly amount: Money | null;
  /**
   * What Fixora asked for (review A1): `RECORDED` with the provider-call record's ask for an object
   * Fixora asked for (an unjoined fact never gets here), `NONE` for a dispute.
   */
  readonly ask: PaymentFactAsk;
  /** The operator who confirmed a fact that settles a lost answer (PC-5a option B). */
  readonly confirmedByUserId: string | null;
}

/** What a transition record says about the fact that caused it: closed values and ids only. */
export interface FactCause {
  readonly source: FactSourceKind;
  /**
   * The provider's own time for the fact, as the provider's statement only: it is never compared
   * with a Fixora time (second review MJ-1). The row times are Fixora's `appliedAt`.
   */
  readonly occurredAt: Date;
  readonly providerEventId?: string;
  readonly reconciliationItemId?: string;
  /** FIX-COM-006 (PC-5a option B): the operator who confirmed a fact that settled a lost answer. */
  readonly confirmedByUserId?: string;
  /** FIX-COM-006 (C6): the Fixora operation id of the call whose answer this is. */
  readonly operationId?: string;
}

/** What an operation did, for FIX-COM-002's audit and FIX-COM-004's events. */
export interface TransitionRecord {
  readonly aggregate: string;
  readonly operation: string;
  readonly aggregateId: string;
  readonly versionRead: number;
  readonly from: string;
  readonly to: string;
  /** Set when a provider-backed fact caused the move (no provider reference: it is CONFIDENTIAL). */
  readonly fact?: FactCause;
}

/** The background jobs of specification section 16. */
export const COMMERCE_JOBS = Object.freeze([
  'ProcessProviderWebhook',
  'ReconcilePayments',
  'EvaluatePayouts',
  'ReleaseEligiblePayouts',
  'RetryFailedPayout',
  'SubscriptionRenewalProjection',
] as const);
export type CommerceJob = (typeof COMMERCE_JOBS)[number];

/**
 * The actor of an operation, authenticated by the caller (decision D-14). A relationship
 * discriminator, not a role: who a person may be is FIX-COM-002's and FIX-COM-005's authorization.
 */
export type CommerceActor =
  | { readonly kind: 'PERSON'; readonly userId: string }
  | { readonly kind: 'JOB'; readonly job: CommerceJob };

/** A price the homeowner approved for a named scope version (OD-W6-04 option A). */
export interface ApprovedPrice {
  readonly scopeVersionId: string;
  readonly amount: Money;
}

/** The first check of every move: a pair the table does not hold is refused, nothing is written. */
export function moveTarget<State extends string, Operation extends string>(
  machine: MachineDefinition<State, Operation>,
  from: State,
  operation: Operation,
): State {
  const to = targetOf(machine, from, operation);
  if (to === undefined) {
    throw new AppError(COMMERCE_INVALID_STATE_TRANSITION, {
      details: { aggregate: machine.aggregate, from, operation },
    });
  }
  return to;
}

export function requireState(state: string, allowed: readonly string[], operation: string): void {
  if (!allowed.includes(state)) {
    throw new AppError(COMMERCE_OPERATION_NOT_ALLOWED_IN_STATE, { details: { operation, state } });
  }
}

export const PRECONDITIONS = Object.freeze([
  'NO_AUTHORIZATION',
  'HOLD_NOT_CURRENT',
  'SCOPE_VERSION_ALREADY_HELD',
  'CAPTURE_ALREADY_RECORDED',
  'NO_CAPTURE',
  'REFUND_UNKNOWN',
  'REFUND_NOT_REQUESTED',
  'FULL_REFUND_FROM_CAPTURED',
  'DISPUTE_UNKNOWN',
  // G-COM-005-2: a dispute of the capture was reported and is not joined to the payment yet
  'DISPUTE_REPORTED',
  // G-COM-005-4: this person closed an item about a dispute of the payment; another must act
  'SECOND_PERSON_NEEDED',
  // OD-COM-002-06: this person had a hand in setting up the company's account; another must send the money
  'PAYEE_SET_UP_BY_YOU',
  // and the other way round: this person released or repeated a payout of the company; another must set it up
  'PAYOUT_SENT_BY_YOU',
  // FIX-COM-005 (a declined charge may be tried again, a declined refund sent again): why it is refused
  'CHARGE_REPORTED',
  'REFUND_REPORTED_PAID',
  // FIX-COM-005 RS-12: later refunds give this money back already
  'REFUND_COVERED',
  // FIX-COM-005 RS-18: they give back a part of it, so staff ask for a refund of the rest
  'REFUND_PARTLY_COVERED',
  // G-COM-005-40, money given back outside the provider: nothing is owed for this refund; it is less than that
  // amount; the provider was never asked to pay it; the record was decided, or a newer one took its place; and a
  // record of this payment waits, so no refund is asked for or sent until people settled it
  'REFUND_NOT_OWED',
  'MORE_THAN_OWED',
  'REFUND_NEVER_SENT',
  'OUTSIDE_RECORD_REPLACED',
  'OUTSIDE_RECORD_WAITING',
  'DECLINE_NOT_PROVEN',
  // G-COM-005-13: withdrawing a refund that was, or may still be, sent to the provider
  'REFUND_SENT',
  'REFUND_REQUEST_OPEN',
  'RECONCILIATION_ITEM_OPEN',
  'HOLD_LAPSED',
  // FIX-COM-002 Part 14: two answers about an earlier request of the payout wait for a person
  'EARLIER_ANSWER_IN_CONFLICT',
  // G-COM-005-9: the last release is not one the provider was too busy to take or not reached for, or
  // it is already being repeated
  'REPEAT_NOT_APPLICABLE',
  // G-COM-005-9: the provider may have forgotten the first request, so the same id proves nothing
  'REPEAT_WINDOW_OVER',
  // G-COM-005-23: whoever released the payout closed an item about it before closings kept their moment, so
  // nobody can show that a repeat was asked for after that
  'JUDGED_AT_UNKNOWN_TIME',
  // G-COM-005-9: the provider reported on a request of this payout, so a person looks first
  'PROVIDER_REPORTED',
  // G-COM-002-14, G-COM-005-9 (C, D): an earlier hold, raise, refund or payout request may still have
  // moved money
  'EARLIER_REQUEST_UNDECIDED',
  // G-COM-002-20: the company was reported as paid by a report that names no request and no known payout
  'PAYOUT_REPORT_UNMATCHED',
  // G-COM-005-7: the provider reported a dispute that no payment has; it may be about any payout, so none is sent
  // until a person has closed its item or a payment has it
  'UNMATCHED_DISPUTE_OPEN',
  // FIX-COM-005 box 2 (G-COM-005-13): nobody saw at the provider that an earlier refund paid nothing
  'EARLIER_REFUND_NOT_CHECKED',
  // G-COM-002-2: two holds of this booking may already sit on the card; staff look at them first
  'EARLIER_HOLDS_NEED_REVIEW',
  // review m3: the provider names another payout object than the one recorded; G-COM-005-13: or a
  // refund that another refund of the payment already holds
  'PROVIDER_REFERENCE_MISMATCH',
  // FIX-COM-005 box 4, the decision about a kept hold: no hold of an ended job waits for one; the work was
  // completed, so it is charged as usual; nobody knows that work was started; a problem report about the job
  // is open; the named record is not one of the job; another decision is open; this one has ended
  'HOLD_NOT_KEPT',
  'WORK_COMPLETED',
  'WORK_START_NOT_KNOWN',
  'PROBLEM_REPORT_OPEN',
  'EVIDENCE_NOT_FOUND',
  'DECISION_OPEN',
  'DECISION_ENDED',
  // the person who confirms a stored amount had another one on the screen
  'AMOUNT_NOT_AS_SEEN',
] as const);
export type Precondition = (typeof PRECONDITIONS)[number];

export function precondition(name: Precondition): AppError {
  return new AppError(COMMERCE_PRECONDITION_NOT_MET, { details: { precondition: name } });
}

export const AMOUNT_RULES = Object.freeze([
  'CURRENCY_MISMATCH',
  'NOT_POSITIVE',
  'HOLD_NOT_RAISED',
  'CAPTURE_NOT_HELD_PRICE',
  // FIX-COM-005 box 4: a decided charge above the hold, or above the price the homeowner approved
  'CHARGE_ABOVE_LIMIT',
  'REFUND_EXCEEDS_REFUNDABLE',
  'DISPUTE_EXCEEDS_CAPTURED',
  'PROVIDER_AMOUNT_MISMATCH',
  // FIX-COM-006 plan D-8: the provider-call record's ask is not the amount the move expects
  'RECORDED_ASK_MISMATCH',
] as const);
export type AmountRule = (typeof AMOUNT_RULES)[number];

export function amountRefused(rule: AmountRule): AppError {
  return new AppError(COMMERCE_AMOUNT_NOT_ALLOWED, { details: { rule } });
}

/** A positive amount in the payment's currency, or the named refusal. A non-`Money` is a TypeError. */
export function requireAmount(
  value: unknown,
  currency: string,
  operation: string,
  field: string,
): Money {
  assertThat(isMoney(value), operation, field, 'a Money value');
  const amount = value as Money;
  if (amount.currency !== currency) throw amountRefused('CURRENCY_MISMATCH');
  if (!isPositive(amount)) throw amountRefused('NOT_POSITIVE');
  return amount;
}

export function requireApprovedPrice(
  value: unknown,
  currency: string,
  operation: string,
  field: string,
): ApprovedPrice {
  assertThat(isRecord(value), operation, field, 'an approved price');
  const price = value as Record<string, unknown>;
  assertThat(isUuid(price.scopeVersionId), operation, `${field}.scopeVersionId`, 'a uuid');
  const amount = requireAmount(price.amount, currency, operation, `${field}.amount`);
  return Object.freeze({ scopeVersionId: price.scopeVersionId as string, amount });
}

/**
 * Decision D-5 (invariant 6; specification section 17), since FIX-COM-006 (plan D-8) on minted
 * evidence only. Returns the fact when its outcome is the one the move records; otherwise refuses and
 * nothing moves. Order: an unknown outcome is never established; anything that is not evidence the
 * payments port minted, a source of another kind, a source that does not match the evidence's origin
 * or evidence about another subject than the move is `COMMERCE_PROVIDER_FACT_REQUIRED`; then it must
 * be the outcome required.
 */
export function requireFact(
  value: unknown,
  required: 'CONFIRMED' | 'DECLINED',
  operation: string,
  subject: PaymentFactSubject,
  confirmation: Confirmation,
): EstablishedFact {
  assertThat(isRecord(value), operation, 'fact', 'a provider fact');
  const fact = value as Record<string, unknown>;
  if (fact.outcome === 'UNKNOWN') throw notEstablished(required, 'UNKNOWN');
  const evidence = fact.evidence;
  if (!isPaymentProviderFact(evidence)) throw new AppError(COMMERCE_PROVIDER_FACT_REQUIRED);
  if (evidence.outcome === 'UNKNOWN') throw notEstablished(required, 'UNKNOWN');
  const source = factSource(fact.source, operation);
  if (evidence.subject !== subject || !boundToEvidence(source, evidence)) {
    throw new AppError(COMMERCE_PROVIDER_FACT_REQUIRED);
  }
  if (evidence.outcome !== required) throw notEstablished(required, evidence.outcome);
  // review A1: a fact about an object Fixora asked for applies only once joined to the recorded ask
  if (isFixoraInitiatedSubject(subject)) {
    const under = askedUnder(confirmation.askedUnder, operation);
    if (evidence.ask.kind !== 'RECORDED') {
      throw notEstablished(required, evidence.outcome, 'RECORDED_ASK');
    }
    // third review Maj2: the ask is this move's own, whatever child rows the caller passes
    if (evidence.ask.operationId !== under) throw amountRefused('RECORDED_ASK_MISMATCH');
  }
  // ADR-0019 PC-5a option B: a fact that settles a lost answer needs an operator's confirmation
  let confirmedByUserId: string | null = null;
  if (evidence.needsConfirmation) {
    if (confirmation.confirmer === undefined) {
      throw notEstablished(required, evidence.outcome, 'PERSON_CONFIRMATION');
    }
    confirmedByUserId =
      confirmation.payment === undefined
        ? requirePerson(confirmation.confirmer, operation)
        : requireOperator(confirmation.payment, confirmation.confirmer, operation);
  }
  const occurredAt = evidence.occurredAt;
  if (occurredAt === null) throw notEstablished(required, 'UNKNOWN'); // unreachable: minted facts carry it
  return Object.freeze({
    outcome: evidence.outcome,
    source,
    occurredAt,
    providerReference: evidence.providerReference,
    amount: evidence.amount,
    ask: evidence.ask,
    confirmedByUserId,
  });
}

/** Review C6: the Commerce source names the same origin the evidence came from. */
function boundToEvidence(source: FactSource, evidence: PaymentProviderFact): boolean {
  const origin = evidence.origin;
  if (source.kind === 'PROVIDER_RESPONSE') {
    return origin.kind === 'PROVIDER_RESPONSE' && origin.operationId === source.operationId;
  }
  if (source.kind === 'PROVIDER_EVENT') {
    return origin.kind === 'PROVIDER_EVENT' && origin.eventId === source.eventId;
  }
  return origin.kind === 'PROVIDER_READ';
}

function notEstablished(
  required: string,
  outcome: ProviderOutcome,
  missing?: 'RECORDED_ASK' | 'PERSON_CONFIRMATION',
): AppError {
  return new AppError(COMMERCE_PROVIDER_OUTCOME_NOT_ESTABLISHED, {
    details: {
      required,
      outcome,
      ...(missing === undefined ? {} : { missing }),
      reconciliation_required: true,
    },
  });
}

const EVENT_ID = /^[\x21-\x7e]{1,255}$/;

function factSource(value: unknown, operation: string): FactSource {
  if (!isRecord(value) || !(FACT_SOURCE_KINDS as readonly unknown[]).includes(value.kind)) {
    throw new AppError(COMMERCE_PROVIDER_FACT_REQUIRED);
  }
  if (value.kind === 'PROVIDER_EVENT') {
    assertThat(isUuid(value.providerEventId), operation, 'fact.source.providerEventId', 'a uuid');
    assertThat(
      typeof value.eventId === 'string' && EVENT_ID.test(value.eventId),
      operation,
      'fact.source.eventId',
      "the provider's event id",
    );
    return Object.freeze({
      kind: 'PROVIDER_EVENT',
      providerEventId: value.providerEventId as string,
      eventId: value.eventId as string,
    });
  }
  if (value.kind === 'RECONCILIATION') {
    assertThat(
      isUuid(value.reconciliationItemId),
      operation,
      'fact.source.reconciliationItemId',
      'a uuid',
    );
    return Object.freeze({
      kind: 'RECONCILIATION',
      reconciliationItemId: value.reconciliationItemId as string,
    });
  }
  assertThat(isUuid(value.operationId), operation, 'fact.source.operationId', 'a uuid');
  return Object.freeze({ kind: 'PROVIDER_RESPONSE', operationId: value.operationId as string });
}

/**
 * FIX-COM-006 (FIX-COM-003 D-23 hand-off; review minor): the ask the provider-call record holds must
 * be the ask the move expects, so a confirmation is checked against what was really asked, never a
 * re-supplied value. Checked before any already-applied answer, so a fact about another ask is never
 * acknowledged as applied. A dispute carries no ask and passes.
 */
export function requireRecordedAsk(fact: EstablishedFact, expected: Money): void {
  if (fact.ask.kind !== 'RECORDED') return;
  const recorded = fact.ask.amount;
  if (recorded.currency !== expected.currency || !equals(recorded, expected)) {
    throw amountRefused('RECORDED_ASK_MISMATCH');
  }
}

/** The operation id Commerce asked under (second and third review Maj2): required on every fact Fixora asked for. */
export function askedUnder(value: unknown, operation: string): string {
  assertThat(isUuid(value), operation, 'askedUnder', 'the operation id Commerce asked under');
  return value as string;
}

/**
 * Review M1: a confirmation that writes or settles a money row must report the provider's amount, and
 * that amount must equal the amount asked for. A fact without one is not established (the record
 * stays pending; reconciliation); another amount is `PROVIDER_AMOUNT_MISMATCH`. Returns the
 * provider's amount, which is what the row records.
 */
export function requireFactAmount(fact: EstablishedFact, asked: Money): Money {
  requireRecordedAsk(fact, asked);
  const reported = reportedAmount(fact);
  if (reported.currency !== asked.currency || !equals(reported, asked)) {
    throw amountRefused('PROVIDER_AMOUNT_MISMATCH');
  }
  return reported;
}

/** The amount a money confirmation reports, or not established (review M1). */
export function reportedAmount(fact: EstablishedFact): Money {
  if (fact.amount === null) {
    throw new AppError(COMMERCE_PROVIDER_OUTCOME_NOT_ESTABLISHED, {
      details: {
        required: fact.outcome,
        outcome: fact.outcome,
        missing: 'AMOUNT',
        reconciliation_required: true,
      },
    });
  }
  return fact.amount;
}

/**
 * Second review m-2: a confirmation the domain has already applied (the synchronous answer, then the
 * webhook, with another event id) is not a mismatch. The operation returns this outcome: no change
 * is minted and no reconciliation is asked for. A different reference or amount still refuses.
 */
export interface AlreadyApplied {
  readonly outcome: 'ALREADY_APPLIED';
}
export const ALREADY_APPLIED: AlreadyApplied = Object.freeze({ outcome: 'ALREADY_APPLIED' });

/** True when a recorded row carries exactly the fact's provider reference and amount. */
export function sameAsRecorded(
  row: { readonly providerReference: string | null; readonly amount: Money },
  fact: EstablishedFact,
  amount: Money,
): boolean {
  return (
    row.providerReference === fact.providerReference &&
    row.amount.currency === amount.currency &&
    equals(row.amount, amount)
  );
}

/**
 * Review M2: every refusal on a provider path (an operation that applies a provider fact) carries
 * `reconciliation_required: true`, because the provider has acted and Fixora has not followed: the
 * caller opens a reconciliation item. A `TypeError` (the caller's bug) passes through unchanged.
 */
export function onProviderPath<T>(run: () => T): T {
  try {
    return run();
  } catch (error) {
    if (isAppError(error)) {
      throw new AppError(error.definition, {
        details: { ...(error.details ?? {}), reconciliation_required: true },
        cause: error,
      });
    }
    throw error;
  }
}

export function factCause(fact: EstablishedFact): FactCause {
  const { source } = fact;
  // PC-5a option B: the operator who confirmed, taken from the operation's actor argument
  const confirmed =
    fact.confirmedByUserId === null ? {} : { confirmedByUserId: fact.confirmedByUserId };
  if (source.kind === 'PROVIDER_EVENT') {
    return Object.freeze({
      source: source.kind,
      occurredAt: fact.occurredAt,
      providerEventId: source.providerEventId,
      ...confirmed,
    });
  }
  if (source.kind === 'RECONCILIATION') {
    return Object.freeze({
      source: source.kind,
      occurredAt: fact.occurredAt,
      reconciliationItemId: source.reconciliationItemId,
      ...confirmed,
    });
  }
  return Object.freeze({
    source: source.kind,
    occurredAt: fact.occurredAt,
    operationId: source.operationId,
    ...confirmed,
  });
}

function assertActor(actor: unknown, operation: string): CommerceActor {
  assertThat(isRecord(actor), operation, 'actor', 'an actor');
  const a = actor as Record<string, unknown>;
  if (a.kind === 'PERSON') {
    assertThat(isUuid(a.userId), operation, 'actor.userId', 'a lowercase uuid');
    return a as unknown as CommerceActor;
  }
  if (a.kind === 'JOB') {
    assertThat(
      (COMMERCE_JOBS as readonly unknown[]).includes(a.job),
      operation,
      'actor.job',
      'a section 16 job',
    );
    return a as unknown as CommerceActor;
  }
  throw new TypeError(`${operation}: actor.kind must be PERSON or JOB`);
}

/** A person, never a job (decision D-14: no automatic capture, refund or release). */
export function requirePerson(actor: unknown, operation: string): string {
  const a = assertActor(actor, operation);
  if (a.kind === 'PERSON') return a.userId;
  throw new AppError(COMMERCE_ACTOR_NOT_PERMITTED);
}

/**
 * A person who is not the payer (review m4; OD-W6-03 option D names a staff member, OD-W6-06 a staff
 * person): fail closed on the payer charging or refunding their own payment. That the person is staff
 * with a recent sign-in is FIX-COM-005's authorization.
 */
export function requireOperator(payment: Payment, actor: unknown, operation: string): string {
  const userId = requirePerson(actor, operation);
  if (userId === payment.payerUserId) throw new AppError(COMMERCE_ACTOR_NOT_PERMITTED);
  return userId;
}

/** The payment's payer (OD-W6-18 option A), or `COMMERCE_ACTOR_NOT_PERMITTED`. */
export function requirePayer(payment: Payment, actor: unknown, operation: string): string {
  const a = assertActor(actor, operation);
  if (a.kind === 'PERSON' && a.userId === payment.payerUserId) return a.userId;
  throw new AppError(COMMERCE_ACTOR_NOT_PERMITTED);
}

/** Callers pass loaded aggregates; anything else is a programming error (the `TypeError` pattern). */
export function assertPayment(value: unknown, operation: string): asserts value is Payment {
  assertThat(isRecord(value), operation, 'payment', 'a loaded payment');
  const p = value as Record<string, unknown>;
  assertThat(isUuid(p.id), operation, 'payment.id', 'a uuid');
  assertThat(Number.isSafeInteger(p.version), operation, 'payment.version', 'an integer');
  assertThat(isPaymentState(p.state), operation, 'payment.state', 'a payment state');
  assertThat(isUuid(p.payerUserId), operation, 'payment.payerUserId', 'a uuid');
  assertThat(isUuid(p.workOrderId), operation, 'payment.workOrderId', 'a uuid');
  assertThat(typeof p.currency === 'string', operation, 'payment.currency', 'a currency code');
}

export function assertPayout(value: unknown, operation: string): asserts value is Payout {
  assertThat(isRecord(value), operation, 'payout', 'a loaded payout');
  const p = value as Record<string, unknown>;
  assertThat(isUuid(p.id), operation, 'payout.id', 'a uuid');
  assertThat(Number.isSafeInteger(p.version), operation, 'payout.version', 'an integer');
  assertThat(isPayoutState(p.state), operation, 'payout.state', 'a payout state');
  assertThat(isUuid(p.paymentId), operation, 'payout.paymentId', 'a uuid');
}

/** Child rows handed in must belong to the payment and carry a `Money` amount of its currency. */
export function assertOwnRows(
  rows: unknown,
  payment: Payment,
  operation: string,
  field: string,
): void {
  if (!Array.isArray(rows)) throw new TypeError(`${operation}: ${field} must be an array`);
  // `Array.from` turns a hole into undefined, which then fails (the FIX-SUP-003 M1 lesson)
  for (const r of Array.from(rows as unknown[])) {
    if (
      !isRecord(r) ||
      !isUuid(r.id) ||
      r.paymentId !== payment.id ||
      !isMoney(r.amount) ||
      r.amount.currency !== payment.currency
    ) {
      throw new TypeError(`${operation}: ${field} must be rows of this payment`);
    }
  }
}

export function assertInstant(
  value: unknown,
  operation: string,
  field: string,
): asserts value is Date {
  assertThat(isDate(value), operation, field, 'a valid Date');
}

export function record(
  machine: MachineDefinition<string, string>,
  operation: string,
  subject: { readonly id: string; readonly version: number },
  from: string,
  to: string,
  fact?: EstablishedFact,
): TransitionRecord {
  return Object.freeze({
    aggregate: machine.aggregate,
    operation,
    aggregateId: subject.id,
    versionRead: subject.version,
    from,
    to,
    ...(fact === undefined ? {} : { fact: factCause(fact) }),
  });
}
