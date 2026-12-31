import type { Transaction } from '@fixora/platform-database';
import type { ClosedCallRead, PaymentProviderFact } from '@fixora/platform-payments';

import type { Payment, ProviderCallIntent, Refund } from '../../domain/aggregates/model.js';
import { reportDisagreesWithRead } from './provider-record.js';
import { recordedForOthers } from './refund-record.js';
import type { CommerceRuntime } from './runtime.js';

/**
 * What a person may confirm about a refund that the provider's record shows as paid (G-COM-005-13, G-COM-005-17,
 * G-COM-005-20), and how many people that takes:
 *
 * - exactly the amount asked for, and nothing says otherwise: one person;
 * - another amount, or a report or answer that says something else, or a payment that is `DISPUTED` (G-COM-002-26;
 *   not one of a recorded charge, where one person is enough): two. One staff member asked the provider,
 *   and another one confirms what it showed. The refund then counts with that amount;
 * - a refund of the provider that Fixora recorded for another refund of the payment: nobody. This one took
 *   nothing of its own, which is another confirmation (`not-taken.ts`).
 */
export interface RefundShownPaid {
  readonly fact: PaymentProviderFact;
  readonly needsTwo: boolean;
  /** Who asked the provider; `null` when no person did. */
  readonly readByUserId: string | null;
  /**
   * Whether a person can confirm it now. Two people need the provider's whole list of refunds as well, because
   * the other word may be about a second refund; without it the provider is asked again.
   */
  readonly confirmable: boolean;
}

/** The refund a read shows as paid, for whatever amount; `null` when it shows none. */
export const paidRefundOf = (
  read: Pick<ClosedCallRead, 'fact' | 'otherRefund'> | undefined,
): PaymentProviderFact | null =>
  read?.fact?.outcome === 'CONFIRMED' ? read.fact : (read?.otherRefund ?? null);

export async function refundShownPaid(
  runtime: CommerceRuntime,
  tx: Transaction,
  input: {
    readonly payment: Pick<Payment, 'id' | 'provider' | 'state'>;
    readonly intent: ProviderCallIntent;
    readonly refunds: readonly Refund[];
    readonly read: ClosedCallRead;
  },
): Promise<RefundShownPaid | undefined> {
  const { payment, intent, refunds, read } = input;
  const fact = paidRefundOf(read);
  if (fact?.providerReference === null || fact === null) return undefined;
  if (recordedForOthers(refunds, intent.refundId).includes(fact.providerReference))
    return undefined;
  const needsTwo =
    read.otherRefund !== null ||
    (payment.state === 'DISPUTED' &&
      (await runtime.keptHolds.recordedChargeJob(tx, payment.id)) === null) ||
    (await reportDisagreesWithRead(runtime, tx, {
      provider: payment.provider,
      intent,
      fact,
      readOrder: read.readOrder,
    }));
  const check = await runtime.providerEvents.loadRefundCheckOfRead(tx, read.id);
  return {
    fact,
    needsTwo,
    readByUserId: check?.readByUserId ?? null,
    confirmable: !needsTwo || (check !== undefined && check.refundsShown !== 'NOT_WHOLE'),
  };
}
