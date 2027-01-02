import { type Money, compare, isMoney } from '@fixora/money';
import { PROVIDER_INVALID_RESPONSE, providerFailure } from '@fixora/platform-adapters';
import type { AppError } from '@fixora/platform-errors';
import { isRecord } from '@fixora/shared-types';

import {
  type CustomerReferenceAnswer,
  type DisputeListAnswer,
  type DisputeListItem,
  type MoneyCallAnswer,
  type MoneyCallStatus,
  PAYEE_STATUSES,
  PAYMENT_DISPUTE_STANDINGS,
  PAYMENT_FACT_SUBJECTS,
  type OnboardingAddress,
  type PayeeOnboardingAnswer,
  type PayeeStatusAnswer,
  type PaymentDisputeStanding,
  type PaymentEntry,
  type PaymentFactSubject,
  type HoldListAnswer,
  type HoldListItem,
  type PlatformFeeStanding,
  type PayoutListAnswer,
  type PayoutListItem,
  type RefundListAnswer,
  type RefundListItem,
  type ReleaseAuthorizationAnswer,
  type StatusAnswer,
} from './ports.js';

/**
 * Strict validation of every adapter answer (FIX-COM-006 plan D-4). The port package does not trust
 * the shape an adapter returns: an answer is copied field by field into a frozen value, and anything
 * that cannot be read exactly as the port contract states is `PROVIDER_INVALID_RESPONSE` (the
 * provider answered, may have acted, the outcome is unknown). In particular a `SUCCEEDED` money
 * answer without the provider's reference or amount is ambiguous and therefore unknown, never a
 * success (FIX-COM-003 hand-off: amounts mandatory on every money confirmation).
 */

/** The provider's opaque reference grammar, the same as the Commerce schema's provider columns. */
export const PROVIDER_REFERENCE_PATTERN = /^[\x21-\x7e]{1,255}$/;
const CLIENT_TOKEN_PATTERN = /^[\x21-\x7e]{1,2048}$/;
const MAX_URL_LENGTH = 2048;
const OPERATION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MONEY_STATUSES: readonly MoneyCallStatus[] = Object.freeze([
  'SUCCEEDED',
  'DECLINED',
  'PENDING',
]);

export function isProviderReference(value: unknown): value is string {
  return typeof value === 'string' && PROVIDER_REFERENCE_PATTERN.test(value);
}

export function isValidInstant(value: unknown): value is Date {
  return value instanceof Date && Number.isFinite(value.getTime());
}

/** Thrown when an answer is unusable; the labels are the port's static provider label and method. */
export class InvalidAnswer extends Error {
  constructor() {
    super('the provider answer does not satisfy the port contract');
  }
}

function invalid(): never {
  throw new InvalidAnswer();
}

function reference(value: unknown): string {
  return isProviderReference(value) ? value : invalid();
}

function optionalReference(value: unknown): string | null {
  return value === null || value === undefined ? null : reference(value);
}

function instant(value: unknown): Date {
  return isValidInstant(value) ? new Date(value.getTime()) : invalid();
}

function optionalAmount(value: unknown): Money | null {
  if (value === null || value === undefined) return null;
  return isMoney(value) ? value : invalid();
}

function httpsUrl(value: unknown): string {
  if (typeof value !== 'string' || value.length > MAX_URL_LENGTH) return invalid();
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return invalid();
  }
  // an address with credentials in it is refused: the entry must never carry a secret
  if (parsed.protocol !== 'https:' || parsed.username !== '' || parsed.password !== '') {
    return invalid();
  }
  return value;
}

function record(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : invalid();
}

export function readMoneyCallAnswer(value: unknown): MoneyCallAnswer {
  const answer = record(value);
  const status = answer.status;
  if (typeof status !== 'string' || !(MONEY_STATUSES as readonly string[]).includes(status)) {
    return invalid();
  }
  const providerReference = optionalReference(answer.providerReference);
  const amount = optionalAmount(answer.amount);
  const occurredAt = instant(answer.occurredAt);
  if (status === 'SUCCEEDED' && (providerReference === null || amount === null)) return invalid();
  if (status === 'PENDING' && providerReference === null) return invalid();
  // FIX-COM-006 P2-D3: the provider's fees, read only on a succeeded answer and within its amount
  const processingFee = feeWithin(answer.processingFee, status, amount);
  const platformFeeReturned = feeWithin(answer.platformFeeReturned, status, amount);
  return Object.freeze({
    status: status as MoneyCallStatus,
    providerReference,
    amount,
    occurredAt,
    processingFee,
    platformFeeReturned,
  });
}

/**
 * ADR-0023 RH-9: a release's answer, which also says whether the hold had already ended. Said on a
 * success only (absent there: this call ended it); on anything else it is an unusable answer.
 */
export function readReleaseAuthorizationAnswer(value: unknown): ReleaseAuthorizationAnswer {
  const answer = readMoneyCallAnswer(value);
  const ended = endedOf(record(value).holdAlreadyEnded, answer.status === 'SUCCEEDED');
  return answer.status === 'SUCCEEDED'
    ? Object.freeze({ ...answer, holdAlreadyEnded: ended ?? false })
    : answer;
}

function endedOf(value: unknown, allowed: boolean): boolean | null {
  if (value === undefined) return null;
  return typeof value === 'boolean' && allowed ? value : invalid();
}

function feeWithin(value: unknown, status: string, amount: Money | null): Money | null {
  const fee = optionalAmount(value);
  if (fee === null) return null;
  if (status !== 'SUCCEEDED' || amount === null) return invalid();
  if (fee.currency !== amount.currency || fee.amountMinor < 0n) return invalid();
  return fee.amountMinor > amount.amountMinor ? invalid() : fee;
}

export function readCustomerReferenceAnswer(value: unknown): CustomerReferenceAnswer {
  const answer = record(value);
  return Object.freeze({
    customerReference: reference(answer.customerReference),
    occurredAt: instant(answer.occurredAt),
  });
}

export function readPaymentEntry(value: unknown): PaymentEntry {
  const answer = record(value);
  const entryReference = reference(answer.entryReference);
  const expiresAt = instant(answer.expiresAt);
  if (answer.kind === 'PROVIDER_HOSTED_PAGE') {
    return Object.freeze({
      kind: 'PROVIDER_HOSTED_PAGE',
      entryReference,
      url: httpsUrl(answer.url),
      expiresAt,
    });
  }
  if (answer.kind === 'PROVIDER_HOSTED_FIELDS') {
    const token = answer.clientToken;
    if (typeof token !== 'string' || !CLIENT_TOKEN_PATTERN.test(token)) return invalid();
    // G-COM-002-1: the account is stated, as a reference or as null; absent is not a valid answer
    if (!Object.hasOwn(answer, 'accountReference')) return invalid();
    const accountReference = optionalReference(answer.accountReference);
    return Object.freeze({
      kind: 'PROVIDER_HOSTED_FIELDS',
      entryReference,
      clientToken: token,
      accountReference,
      expiresAt,
    });
  }
  return invalid();
}

export function readOnboardingAddress(value: unknown): OnboardingAddress {
  const answer = record(value);
  return Object.freeze({ url: httpsUrl(answer.url), expiresAt: instant(answer.expiresAt) });
}

export function readPayeeOnboardingAnswer(value: unknown): PayeeOnboardingAnswer {
  const answer = record(value);
  const onboarding = answer.onboarding;
  const page =
    onboarding === null || onboarding === undefined ? null : readOnboardingAddress(onboarding);
  return Object.freeze({
    payeeReference: reference(answer.payeeReference),
    onboarding: page,
    occurredAt: instant(answer.occurredAt),
  });
}

export function readPayeeStatusAnswer(value: unknown): PayeeStatusAnswer {
  const answer = record(value);
  const status = answer.status;
  if (typeof status !== 'string' || !(PAYEE_STATUSES as readonly string[]).includes(status)) {
    return invalid();
  }
  return Object.freeze({
    status: status as PayeeStatusAnswer['status'],
    occurredAt: instant(answer.occurredAt),
  });
}

/** A status read; a found `SUCCEEDED` operation, like a call's answer, must name its amount. */
export function readStatusAnswer(
  value: unknown,
  allowed: readonly PaymentFactSubject[] = PAYMENT_FACT_SUBJECTS,
): StatusAnswer {
  const answer = record(value);
  if (answer.found === false) {
    const heldAmount = optionalAmount(answer.heldAmount);
    return Object.freeze({
      found: false,
      ...(answer.holdStands === true ? { holdStands: true as const } : {}),
      ...(answer.holdStands === true && heldAmount !== null ? { heldAmount } : {}),
      ...(answer.holdStands === true &&
      typeof answer.raisedBy === 'string' &&
      OPERATION_ID.test(answer.raisedBy)
        ? { raisedBy: answer.raisedBy }
        : {}),
      ...(answer.holdStands === true && answer.holdEndsAt !== undefined
        ? { holdEndsAt: instant(answer.holdEndsAt) }
        : {}),
      ...(answer.nothingTaken === true ? { nothingTaken: true as const } : {}),
      ...(isProviderReference(answer.holdGone) ? { holdGone: answer.holdGone } : {}),
    });
  }
  if (answer.found !== true) return invalid();
  const subject = answer.subject;
  if (typeof subject !== 'string' || !(allowed as readonly string[]).includes(subject)) {
    return invalid();
  }
  const status = answer.status;
  if (typeof status !== 'string' || !(MONEY_STATUSES as readonly string[]).includes(status)) {
    return invalid();
  }
  const amount = optionalAmount(answer.amount);
  if (status === 'SUCCEEDED' && amount === null) return invalid();
  // G-COM-002-6: the provider's card fee is a fact about a succeeded capture only
  const processingFee = feeWithin(answer.processingFee, status, amount);
  if (processingFee !== null && subject !== 'CAPTURE') return invalid();
  // G-COM-005-21: so is the platform fee it took
  const platformFee = feeWithin(answer.platformFee, status, amount);
  if (platformFee !== null && subject !== 'CAPTURE') return invalid();
  // ADR-0023 RH-9: said of a hold that ended, and of nothing else
  const ended = endedOf(
    answer.holdAlreadyEnded,
    subject === 'AUTHORIZATION_RELEASE' && status === 'SUCCEEDED',
  );
  return Object.freeze({
    found: true,
    subject: subject as PaymentFactSubject,
    status: status as MoneyCallStatus,
    providerReference: reference(answer.providerReference),
    amount,
    occurredAt: instant(answer.occurredAt),
    processingFee,
    ...(platformFee === null ? {} : { platformFee }),
    ...(ended === null ? {} : { holdAlreadyEnded: ended }),
  });
}

/** A dispute list; one that names a dispute twice is unusable. */
export function readDisputeListAnswer(value: unknown): DisputeListAnswer {
  const answer = record(value);
  if (answer.complete === false) return Object.freeze({ complete: false });
  if (answer.complete !== true || !Array.isArray(answer.disputes)) return invalid();
  const disputes = answer.disputes.map((item: unknown): DisputeListItem => {
    const { providerReference, standing, amount } = record(item);
    if (
      !isMoney(amount) ||
      amount.amountMinor <= 0n ||
      typeof standing !== 'string' ||
      !(PAYMENT_DISPUTE_STANDINGS as readonly string[]).includes(standing)
    ) {
      return invalid();
    }
    return Object.freeze({
      providerReference: reference(providerReference),
      standing: standing as PaymentDisputeStanding,
      amount,
    });
  });
  if (new Set(disputes.map((d) => d.providerReference)).size !== disputes.length) return invalid();
  return Object.freeze({ complete: true, disputes: Object.freeze(disputes) });
}

/** The fee beside a list of refunds: never more returned than taken, in one currency. */
function feeStanding(value: unknown): PlatformFeeStanding | null {
  if (value === undefined || value === null) return null;
  const { taken, returned } = record(value);
  if (!isMoney(taken) || !isMoney(returned) || taken.currency !== returned.currency) {
    return invalid();
  }
  if (returned.amountMinor < 0n || compare(returned, taken) > 0) return invalid();
  return Object.freeze({ taken, returned });
}

/** A refund list; one that names a refund twice, or one without an amount, is unusable. */
export function readRefundListAnswer(value: unknown): RefundListAnswer {
  const answer = record(value);
  if (answer.complete === false) return Object.freeze({ complete: false });
  if (answer.complete !== true || !Array.isArray(answer.refunds)) return invalid();
  const refunds = answer.refunds.map((item: unknown): RefundListItem => {
    const { providerReference, status, amount } = record(item);
    if (!(MONEY_STATUSES as readonly unknown[]).includes(status) || !isMoney(amount)) {
      return invalid();
    }
    return Object.freeze({
      providerReference: reference(providerReference),
      status: status as MoneyCallStatus,
      amount,
    });
  });
  if (new Set(refunds.map((r) => r.providerReference)).size !== refunds.length) return invalid();
  const platformFee = feeStanding(answer.platformFee);
  return Object.freeze({
    complete: true,
    refunds: Object.freeze(refunds),
    ...(platformFee === null ? {} : { platformFee }),
  });
}

/** A payout list; one that names a payout twice is unusable. */
export function readPayoutListAnswer(value: unknown): PayoutListAnswer {
  const answer = record(value);
  if (answer.complete === false) return Object.freeze({ complete: false });
  if (answer.complete !== true || !Array.isArray(answer.payouts)) return invalid();
  const payouts = answer.payouts.map((item: unknown): PayoutListItem => {
    const { providerReference, status, amount, occurredAt, operationId } = record(item);
    if (
      !(MONEY_STATUSES as readonly unknown[]).includes(status) ||
      !(amount === null || isMoney(amount)) ||
      !(operationId === null || (typeof operationId === 'string' && operationId !== ''))
    ) {
      return invalid();
    }
    return Object.freeze({
      providerReference: reference(providerReference),
      status: status as MoneyCallStatus,
      amount,
      occurredAt: instant(occurredAt),
      operationId,
    });
  });
  if (new Set(payouts.map((p) => p.providerReference)).size !== payouts.length) return invalid();
  return Object.freeze({ complete: true, payouts: Object.freeze(payouts) });
}

/** A list of holds; one that names a hold twice, or does not say what one is, is unusable. */
export function readHoldListAnswer(value: unknown): HoldListAnswer {
  const answer = record(value);
  if (answer.complete === false) return Object.freeze({ complete: false });
  if (answer.complete !== true || !Array.isArray(answer.holds)) return invalid();
  const holds = answer.holds.map((item: unknown): HoldListItem => {
    const { providerReference, operationId, gone } = record(item);
    if (typeof gone !== 'boolean') return invalid();
    if (operationId !== null && typeof operationId !== 'string') return invalid();
    return Object.freeze({ providerReference: reference(providerReference), operationId, gone });
  });
  if (new Set(holds.map((h) => h.providerReference)).size !== holds.length) return invalid();
  return Object.freeze({ complete: true, holds: Object.freeze(holds) });
}

/** The `PROVIDER_INVALID_RESPONSE` failure for an unusable answer, with static labels only. */
export function invalidResponse(provider: string, operation: string): AppError {
  return providerFailure(PROVIDER_INVALID_RESPONSE, { provider, operation });
}
