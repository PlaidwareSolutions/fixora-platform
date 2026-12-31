import { type Money, type MoneyWire, toWire } from '@fixora/money';
import type { Transaction } from '@fixora/platform-database';
import {
  type MutatingOperation,
  readPaymentCall,
  readPaymentCallStanding,
} from '@fixora/platform-payments';

/**
 * What the provider answered to one request, as staff see it (FIX-OPSW-008 S-3; Commerce section 8).
 * Before this, a person asked to confirm an outcome could not see it. Read from the call record of
 * ADR-0019 only: no provider is called, and nothing is written.
 *
 * - `NOT_ASKED`: no call is recorded, so the provider has not been asked;
 * - `IN_PROGRESS`: the call is running now, so its own answer is still expected, whatever an early
 *   report already said;
 * - `PENDING`: the provider took the request and has not finished it;
 * - `NOT_APPLIED`: the request was not sent, or the provider refused to take it;
 * - `UNKNOWN`: it was asked and nobody knows the outcome, or the recorded answer does not fit the
 *   request (another operation, or another amount than was asked). **Never read as success or as a
 *   decline**;
 * - `CONFIRMED`, `DECLINED`: the recorded answer.
 *
 * It is the answer to the call itself. A report that comes later about a call the provider already
 * answered (`PENDING`, then a webhook) does not change it: the record's state and the request's
 * resolution say that. A report that settles a call whose answer was lost is recorded as its answer.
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
  /** The amount the provider confirmed, always the amount asked; `null` for every other status. */
  readonly amount: MoneyWire | null;
  /**
   * True while a person must still confirm an answer that came after it had been lost (ADR-0019
   * PC-5a). False once the request is resolved.
   */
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
  /** The request is resolved: nobody has to confirm its answer any more. */
  readonly resolved: boolean;
  /** Another hold is named for the request too, so only two people settle it, after looks of their own. */
  readonly forTwo?: boolean;
}

const same = (a: Money, b: Money): boolean =>
  a.amountMinor === b.amountMinor && a.currency === b.currency;

export async function providerAnswerOf(
  tx: Transaction,
  asked: AskedCall,
): Promise<ProviderAnswerDto> {
  const standing = await readPaymentCallStanding(tx, asked.operationId);
  const result = await readPaymentCall(tx, asked.operationId);
  if (standing === undefined || result === undefined) return answer('NOT_ASKED');
  // `readPaymentCall` says UNKNOWN for a call still running, and an early report's news as if the call
  // had answered. An answer a person must confirm is shown at once: that call's own answer was lost
  const toConfirm = 'fact' in result && result.fact?.needsConfirmation === true;
  if (standing.answerExpected && !toConfirm) return answer('IN_PROGRESS');
  if (result.operation !== asked.operation) return answer('UNKNOWN');
  // it is about one of the holds that are named, so nobody knows yet what became of the request (G-COM-005-51)
  if (toConfirm && asked.forTwo === true) return answer('UNKNOWN');
  switch (result.status) {
    case 'PENDING':
    case 'NOT_APPLIED':
    case 'UNKNOWN':
      return answer(result.status);
    case 'SUCCEEDED':
    case 'DECLINED': {
      const { fact } = result;
      if (fact?.ask.kind !== 'RECORDED' || !same(fact.ask.amount, asked.amount)) {
        return answer('UNKNOWN');
      }
      const needsConfirmation = fact.needsConfirmation && !asked.resolved;
      if (result.status === 'DECLINED') return answer('DECLINED', null, needsConfirmation);
      // the amount the provider REPORTED, not only the recorded ask: Commerce refuses any other
      // amount, so a success with one is not an answer to this request
      if (fact.amount === null || !same(fact.amount, asked.amount)) return answer('UNKNOWN');
      return answer('CONFIRMED', fact.amount, needsConfirmation);
    }
  }
}
