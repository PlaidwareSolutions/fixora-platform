import { type Money, type MoneyWire, toWire } from '@fixora/money';
import type { Transaction } from '@fixora/platform-database';
import {
  type MutatingOperation,
  isPaymentCallInLease,
  readPaymentCall,
} from '@fixora/platform-payments';

/**
 * What the provider answered to one request, as staff see it (FIX-OPSW-008 S-3; Commerce section 8).
 * Before this, a person asked to confirm an outcome could not see it. Read from the call record of
 * ADR-0019 only: no provider is called, and nothing is written.
 *
 * - `NOT_ASKED`: no call is recorded, so the provider has not been asked;
 * - `IN_PROGRESS`: the call is running now;
 * - `PENDING`: the provider took the request and has not finished it;
 * - `NOT_APPLIED`: the request was not sent, or the provider refused to take it;
 * - `UNKNOWN`: it was asked and nobody knows the outcome. **Never read as success or as a decline**;
 * - `CONFIRMED`, `DECLINED`: the recorded answer.
 *
 * `CONFIRMED` on a payout release means the provider took the payout, not that the money arrived.
 */
export const PROVIDER_ANSWER_STATUSES = Object.freeze([
  'NOT_ASKED',
  'IN_PROGRESS',
  'PENDING',
  'NOT_APPLIED',
  'UNKNOWN',
  'CONFIRMED',
  'DECLINED',
] as const);

export interface ProviderAnswerDto {
  readonly status: (typeof PROVIDER_ANSWER_STATUSES)[number];
  /** The amount the provider confirmed; `null` for every other status. */
  readonly amount: MoneyWire | null;
  /** True when the answer came after it had been lost: a person confirms it (ADR-0019 PC-5a). */
  readonly needs_confirmation: boolean;
}

const answer = (
  status: ProviderAnswerDto['status'],
  amount: Money | null = null,
  needsConfirmation = false,
): ProviderAnswerDto =>
  Object.freeze({
    status,
    amount: amount === null ? null : toWire(amount),
    needs_confirmation: needsConfirmation,
  });

/** The request the answer must be about: a recorded call of another ask is not its answer. */
export interface AskedCall {
  readonly operationId: string;
  readonly operation: MutatingOperation;
  readonly amount: Money;
}

export async function providerAnswerOf(
  tx: Transaction,
  asked: AskedCall,
): Promise<ProviderAnswerDto> {
  // first: `readPaymentCall` answers a call still running as UNKNOWN
  if (await isPaymentCallInLease(tx, asked.operationId)) return answer('IN_PROGRESS');
  const result = await readPaymentCall(tx, asked.operationId);
  if (result === undefined) return answer('NOT_ASKED');
  if (result.operation !== asked.operation) return answer('UNKNOWN');
  switch (result.status) {
    case 'PENDING':
    case 'NOT_APPLIED':
    case 'UNKNOWN':
      return answer(result.status);
    case 'SUCCEEDED':
    case 'DECLINED': {
      const { fact } = result;
      if (
        fact?.ask.kind !== 'RECORDED' ||
        fact.ask.amount.amountMinor !== asked.amount.amountMinor ||
        fact.ask.amount.currency !== asked.amount.currency
      ) {
        return answer('UNKNOWN');
      }
      return result.status === 'SUCCEEDED'
        ? answer('CONFIRMED', fact.amount, fact.needsConfirmation)
        : answer('DECLINED', null, fact.needsConfirmation);
    }
  }
}
