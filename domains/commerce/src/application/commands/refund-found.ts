import type { Transaction } from '@fixora/platform-database';
import {
  type RefundListAnswer,
  latestClosedCallRead,
  listOwnAnswers,
  readPaymentCallStanding,
} from '@fixora/platform-payments';

import type {
  FoundRefund,
  Payment,
  ProviderCallIntent,
  Refund,
} from '../../domain/aggregates/model.js';
import { refundsThatTookNothing } from './earlier-requests.js';
import { readRefundRecord, wasRefundSaidPaid } from './refund-record.js';
import type { CommerceRuntime } from './runtime.js';

/**
 * A refund that Fixora never asked for, for example one made by hand at the provider (FIX-COM-005 box 4). One
 * person asks for the provider's whole list, another one confirms exactly this refund, and it is recorded as given
 * back. Fixora cannot know who made it: the provider does not say, so neither of the two is refused for that.
 */

/** Every name at the provider that something said about a refund that Fixora asked for on this payment. */
async function namesOfRequests(
  runtime: Pick<CommerceRuntime, 'intents'>,
  tx: Transaction,
  paymentId: string,
): Promise<ReadonlySet<string>> {
  const names = new Set<string>();
  const intents = await runtime.intents.listIntentsForPayment(tx, paymentId);
  for (const { operationId } of intents.filter((i) => i.providerOperation === 'refund')) {
    for (const own of await listOwnAnswers(tx, operationId)) {
      if (own.providerReference !== null) names.add(own.providerReference);
    }
    const shown = (await latestClosedCallRead(tx, operationId))?.fact?.providerReference;
    if (shown !== undefined && shown !== null) names.add(shown);
  }
  return names;
}

/**
 * The refunds in the provider's list that were paid and that nothing connects with a request of Fixora. One that is
 * recorded, with whatever amount, or that a request, an answer or a report names has rules of its own.
 */
export async function foundIn(
  runtime: Pick<CommerceRuntime, 'payments' | 'intents' | 'providerEvents'>,
  tx: Transaction,
  listed: RefundListAnswer,
  refunds: readonly Refund[],
  /** The refund that the read itself found, which is confirmed as its own. */
  own: string | null,
  { paymentId }: Pick<ProviderCallIntent, 'paymentId'>,
): Promise<readonly Pick<FoundRefund, 'providerReference' | 'amount'>[]> {
  if (!listed.complete) return [];
  const payment = await runtime.payments.loadPayment(tx, paymentId);
  if (payment === undefined) throw new Error('foundIn: the payment vanished');
  const named = await namesOfRequests(runtime, tx, paymentId);
  const found: Pick<FoundRefund, 'providerReference' | 'amount'>[] = [];
  for (const { status, providerReference, amount } of listed.refunds) {
    if (status !== 'SUCCEEDED' || providerReference === own || named.has(providerReference))
      continue;
    if (refunds.some((r) => r.providerReference === providerReference)) continue;
    const { provider } = payment;
    const request = await runtime.providerEvents.findRefundRequestOfReference(tx, {
      provider,
      providerReference,
    });
    if (request === undefined) found.push({ providerReference, amount });
  }
  return found;
}

/**
 * Whether a refund that Fixora asked for on this payment was sent and nobody knows that it took nothing. The one
 * that was found may be that very refund, so it is settled first.
 */
export async function isRefundUndecided(
  runtime: Pick<CommerceRuntime, 'payments' | 'intents' | 'providerEvents'>,
  tx: Transaction,
  payment: Pick<Payment, 'id'>,
): Promise<boolean> {
  const refunds = await runtime.payments.listRefunds(tx, payment.id);
  const paid = new Set(refunds.filter((r) => r.status === 'COMPLETED').map((r) => r.id));
  const tookNothing = await refundsThatTookNothing(runtime, tx, payment.id, { andDeclined: true });
  for (const intent of await runtime.intents.listIntentsForPayment(tx, payment.id)) {
    const { refundId, operationId, notTakenAt } = intent;
    if (refundId === null || paid.has(refundId)) continue;
    // never sent, so it cannot be the one
    if ((await readPaymentCallStanding(tx, operationId)) === undefined) continue;
    const isEnded = tookNothing.has(refundId) || notTakenAt !== null;
    if (!isEnded || (await wasRefundSaidPaid(runtime, tx, operationId))) return true;
    if ((await readRefundRecord(runtime, tx, operationId)).mayStillBePaid) return true;
  }
  return false;
}
