import {
  PROVIDER_OUTCOME_UNKNOWN,
  type ProviderCallContext,
  isProviderFailure,
  providerFailure,
} from '@fixora/platform-adapters';
import { isRecord } from '@fixora/shared-types';

import {
  InvalidAnswer,
  invalidResponse,
  readPayeeStatusAnswer,
  readStatusAnswer,
} from './answers.js';
import { type PaymentProviderFact, mintPaymentFact } from './facts.js';
import type {
  MarketplacePayoutProvider,
  PayeeStatusAnswer,
  PaymentFactSubject,
  PaymentGateway,
  PaymentStatusQuery,
  StatusAnswer,
  StatusQuery,
} from './ports.js';

/**
 * Provider status reads (ADR-0019 PC-5): the reconciliation's view of the provider's own record. A
 * read changes nothing at the provider, so it carries no operation id and makes no record. Its
 * validated answer is registered here, so `resolvePaymentCall` and `paymentFactFromRead` accept only
 * a read the port really made. A provider failure is thrown unchanged; an unusable answer is
 * `PROVIDER_INVALID_RESPONSE`; any other thrown value is `PROVIDER_OUTCOME_UNKNOWN`.
 */
export interface PaymentStatusRead {
  readonly provider: string;
  readonly answer: StatusAnswer;
}

const READS = new WeakSet<object>();

export function isPaymentStatusRead(value: unknown): value is PaymentStatusRead {
  return typeof value === 'object' && value !== null && READS.has(value);
}

const PAYMENT_SUBJECTS: readonly PaymentFactSubject[] = Object.freeze([
  'AUTHORIZATION',
  'CAPTURE',
  'REFUND',
  'DISPUTE',
]);
const PAYOUT_SUBJECTS: readonly PaymentFactSubject[] = Object.freeze([
  'PAYOUT_RELEASE',
  'PAYOUT_PAID',
]);

async function guarded<T>(
  provider: string,
  operation: string,
  run: () => Promise<unknown>,
  read: (value: unknown) => T,
): Promise<T> {
  let raw: unknown;
  try {
    raw = await run();
  } catch (error) {
    if (isProviderFailure(error)) throw error;
    throw providerFailure(PROVIDER_OUTCOME_UNKNOWN, { provider, operation, cause: error });
  }
  try {
    return read(raw);
  } catch (error) {
    if (error instanceof InvalidAnswer) throw invalidResponse(provider, operation);
    throw error;
  }
}

function mintRead(provider: string, answer: StatusAnswer): PaymentStatusRead {
  const read = Object.freeze({ provider, answer });
  READS.add(read);
  return read;
}

function assertPort(port: unknown, where: string): void {
  if (!isRecord(port) || typeof port.provider !== 'string') {
    throw new TypeError(`${where}: the port must carry its provider label`);
  }
}

/** Reads the provider's record of a payment operation or object (`getPaymentStatus`). */
export async function readPaymentStatus(
  gateway: PaymentGateway,
  query: PaymentStatusQuery,
  context: ProviderCallContext,
): Promise<PaymentStatusRead> {
  assertPort(gateway, 'readPaymentStatus');
  const answer = await guarded(
    gateway.provider,
    'getPaymentStatus',
    () => gateway.getPaymentStatus(query, context),
    (value) => readStatusAnswer(value, PAYMENT_SUBJECTS),
  );
  return mintRead(gateway.provider, answer);
}

/** Reads the provider's record of a payout (`getPayoutStatus`). */
export async function readPayoutStatus(
  payouts: MarketplacePayoutProvider,
  query: StatusQuery,
  context: ProviderCallContext,
): Promise<PaymentStatusRead> {
  assertPort(payouts, 'readPayoutStatus');
  const answer = await guarded(
    payouts.provider,
    'getPayoutStatus',
    () => payouts.getPayoutStatus(query, context),
    (value) => readStatusAnswer(value, PAYOUT_SUBJECTS),
  );
  return mintRead(payouts.provider, answer);
}

/** Reads a payee's onboarding status (`getPayeeStatus`); not a money fact. */
export function readPayeeStatus(
  payouts: MarketplacePayoutProvider,
  input: { readonly payeeReference: string },
  context: ProviderCallContext,
): Promise<PayeeStatusAnswer> {
  assertPort(payouts, 'readPayeeStatus');
  return guarded(
    payouts.provider,
    'getPayeeStatus',
    () => payouts.getPayeeStatus(input, context),
    readPayeeStatusAnswer,
  );
}

/**
 * The fact a status read establishes on its own (a reconciliation of an object Fixora did not call
 * for, such as a dispute): `null` when the read found nothing or a pending object. Origin
 * `PROVIDER_READ`, no operation id, no recorded ask.
 */
export function paymentFactFromRead(read: PaymentStatusRead): PaymentProviderFact | null {
  if (!isPaymentStatusRead(read)) {
    throw new TypeError(
      'paymentFactFromRead: read must be one readPaymentStatus or readPayoutStatus returned',
    );
  }
  const answer = read.answer;
  if (!answer.found || answer.status === 'PENDING') return null;
  return mintPaymentFact({
    subject: answer.subject,
    outcome: answer.status === 'SUCCEEDED' ? 'CONFIRMED' : 'DECLINED',
    providerReference: answer.providerReference,
    amount: answer.amount,
    askedAmount: null,
    occurredAt: answer.occurredAt,
    origin: { kind: 'PROVIDER_READ', operationId: null },
  });
}
