import type { Transaction } from '@fixora/platform-database';
import {
  type PaymentProviderFact,
  closedCallLastShown,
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
 * Whether a report stands against what a read found: the refund reported as not paid since that read
 * began, or reported as paid under another reference or for another amount. An earlier report that it
 * was not paid is older news than the read.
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
