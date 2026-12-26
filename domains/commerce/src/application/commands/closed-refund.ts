import type { Transaction } from '@fixora/platform-database';
import {
  type PaymentProviderFact,
  closedCallLastShown,
  listOwnAnswers,
  readPaymentCall,
  readPaymentCallStanding,
} from '@fixora/platform-payments';

import type {
  ProviderCallIntent,
  ReconciliationItem,
  Refund,
} from '../../domain/aggregates/model.js';
import { itemsAbout } from './capture-attempts.js';
import type { CommerceRuntime } from './runtime.js';

/**
 * A refund whose request was closed without a result, and which the provider paid after all
 * (G-COM-005-13; ADR-0019 PC-5, second amendment of 2026-12-24): when a person may ask about it, and
 * what stops them confirming what the provider shows. The read itself runs in `advance.ts`, the
 * confirmation in `reconcile.ts`.
 */

/** The open items that tell a person about a refund the provider shows as paid. */
export const AWAITS_PERSON: ReadonlySet<string> = new Set([
  'CONFIRMATION_REQUIRED',
  'PROVIDER_ANSWER_CONFLICT',
]);

async function refundOf(
  runtime: Pick<CommerceRuntime, 'payments'>,
  tx: Transaction,
  intent: ProviderCallIntent,
): Promise<Refund | undefined> {
  if (intent.providerOperation !== 'refund') return undefined;
  const refunds = await runtime.payments.listRefunds(tx, intent.paymentId);
  return refunds.find((refund) => refund.id === intent.refundId);
}

/**
 * `ASK`: the request is closed with a person, a call was made for it, that call can answer no more, and
 * the refund is not recorded as paid. `ANSWER_EXPECTED`: the same, but its own answer may still come.
 * `NO`: any other request; the ordinary rules apply.
 */
export async function closedRefundStanding(
  runtime: CommerceRuntime,
  tx: Transaction,
  intent: ProviderCallIntent,
): Promise<'ASK' | 'ANSWER_EXPECTED' | 'NO'> {
  if (intent.resolution !== 'RECONCILIATION') return 'NO';
  const refund = await refundOf(runtime, tx, intent);
  if (refund === undefined || refund.status === 'COMPLETED') return 'NO';
  const call = await readPaymentCallStanding(tx, intent.operationId);
  if (call === undefined) return 'NO';
  return call.answerExpected ? 'ANSWER_EXPECTED' : 'ASK';
}

/**
 * Whether the request's step is already recorded: applied by an answer or a report, or a refund a
 * person confirmed after its request had been closed. A request keeps the resolution it was closed
 * with, so the refund itself says the second. News about such a request is compared, never applied.
 */
export async function isStepRecorded(
  runtime: Pick<CommerceRuntime, 'payments'>,
  tx: Transaction,
  intent: ProviderCallIntent,
): Promise<boolean> {
  if (intent.resolution === 'APPLIED') return true;
  return (await refundOf(runtime, tx, intent))?.status === 'COMPLETED';
}

/**
 * Whether the provider's own record shows this refund as paid while Fixora has not recorded it. Until a
 * person records it, nothing more of the payment is refunded: the money may already have moved.
 */
export async function isShownPaidOnly(
  runtime: Pick<CommerceRuntime, 'payments'>,
  tx: Transaction,
  intent: ProviderCallIntent,
): Promise<boolean> {
  if (intent.providerOperation !== 'refund') return false;
  if ((await closedCallLastShown(tx, intent.operationId)) !== 'SUCCEEDED') return false;
  return !(await isStepRecorded(runtime, tx, intent));
}

/**
 * Whether the provider's own answer to the call stands against what a read found: it said that the money
 * moved for another amount or under another reference. The latest answer may never have been compared,
 * and an alert about it may be closed, so the kept answers are read, not the alerts. An amount nobody
 * kept counts as another one when the answer contradicted what had settled the call.
 * An answer "declined" saved after the read began is not looked for, unlike such a report: a read starts
 * only when the call can answer no more.
 */
async function ownAnswerDisagrees(
  tx: Transaction,
  operationId: string,
  fact: PaymentProviderFact,
): Promise<boolean> {
  const otherReference = (reference: string | null) =>
    reference !== null && reference !== fact.providerReference;
  const otherAmount = (amount: PaymentProviderFact['amount']) =>
    amount?.amountMinor !== fact.amount?.amountMinor || amount?.currency !== fact.amount?.currency;
  for (const { state, conflict, providerReference, amount } of await listOwnAnswers(
    tx,
    operationId,
  )) {
    if (state !== 'SUCCEEDED' && state !== 'PENDING') continue;
    if (otherReference(providerReference)) return true;
    if (state === 'SUCCEEDED' && (amount === null ? conflict : otherAmount(amount))) return true;
  }
  // an answer saved before amounts were kept with it, when it settled the call
  const recorded = await readPaymentCall(tx, operationId);
  if (recorded?.status !== 'SUCCEEDED' || recorded.fact === null) return false;
  return otherReference(recorded.fact.providerReference) || otherAmount(recorded.fact.amount);
}

/**
 * Whether a report, or the call's own answer, stands against what a read found: the refund reported as
 * not paid since that read began, or reported or answered as paid under another reference or for
 * another amount. An earlier report that it was not paid is older news than the read.
 */
export async function reportDisagreesWithRefundRead(
  runtime: CommerceRuntime,
  tx: Transaction,
  input: {
    readonly provider: string;
    readonly operationId: string;
    readonly fact: PaymentProviderFact;
    readonly readAt: Date;
  },
): Promise<boolean> {
  const { fact } = input;
  if (fact.providerReference === null) throw new Error('refund read: a finding names its refund');
  if (await ownAnswerDisagrees(tx, input.operationId, fact)) return true;
  const reports = await runtime.providerEvents.listRefundReports(tx, {
    provider: input.provider,
    operationId: input.operationId,
    providerReference: fact.providerReference,
  });
  return reports.some((report) => {
    if (report.outcome === 'DECLINED') return report.storedAt.getTime() >= input.readAt.getTime();
    if (report.outcome !== 'CONFIRMED') return false;
    return (
      report.providerReference !== fact.providerReference ||
      report.amount?.amountMinor !== fact.amount?.amountMinor ||
      report.amount?.currency !== fact.amount?.currency
    );
  });
}

/** Every item about the request: the one it names, and those recorded for it later. */
export async function itemsAboutRequest(
  runtime: CommerceRuntime,
  tx: Transaction,
  intent: ProviderCallIntent,
): Promise<readonly ReconciliationItem[]> {
  const items = await runtime.reconciliation.listReconciliationItemsForPayment(
    tx,
    intent.paymentId,
  );
  return itemsAbout(runtime, tx, [intent], items);
}
