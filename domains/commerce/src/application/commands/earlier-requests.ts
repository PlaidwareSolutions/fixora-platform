import type { Transaction } from '@fixora/platform-database';
import { readPaymentCallStanding } from '@fixora/platform-payments';

import type {
  IntentProviderOperation,
  Payment,
  ProviderCallIntent,
} from '../../domain/aggregates/model.js';
import { type Precondition, precondition } from '../../domain/state-machines/common.js';
import type { CommerceRuntime } from './runtime.js';

/**
 * Whether an earlier request may still move money (G-COM-002-14). A provider report can say
 * "declined" before the call itself answers, and the call may then answer that it succeeded. So a
 * second hold, raise or refund is sent only once the earlier one is out of the way. It is asked twice:
 * when a person asks, and in the claim just before the send, because news can arrive in between.
 */
export type EarlierRequestInTheWay = Extract<
  Precondition,
  'EARLIER_ANSWER_IN_CONFLICT' | 'EARLIER_REQUEST_UNDECIDED'
>;

/** The requests this check covers. A capture has rules of its own (FIX-COM-005). */
export type GuardedOperation = Exclude<IntentProviderOperation, 'capture'>;

/**
 * Why this request is still in the way, or `undefined` when it is not:
 *
 * - two answers about it disagree and a person has not closed the item;
 * - it is not decided yet;
 * - it is decided, but nothing proves the outcome. Proof is a success that was applied, or the call's
 *   own answer that it took nothing, at its only attempt (a second attempt says nothing about the
 *   first: G-COM-005-9). A request that was never sent took nothing. Failing that, a person must have
 *   closed an item about it after the call could no longer answer, with none left open.
 */
export async function requestInTheWay(
  runtime: Pick<CommerceRuntime, 'reconciliation' | 'providerEvents'>,
  tx: Transaction,
  request: Pick<ProviderCallIntent, 'operationId' | 'resolution'>,
): Promise<EarlierRequestInTheWay | undefined> {
  const { operationId, resolution } = request;
  const items = await runtime.reconciliation.listItemsOfOperation(tx, operationId);
  const open = items.filter((item) => item.status === 'OPEN');
  if (open.some((item) => item.kind === 'PROVIDER_ANSWER_CONFLICT')) {
    return 'EARLIER_ANSWER_IN_CONFLICT';
  }
  if (resolution === null) return 'EARLIER_REQUEST_UNDECIDED';
  const call = await readPaymentCallStanding(tx, operationId);
  if (call === undefined) return undefined;
  if (
    resolution === 'APPLIED' &&
    (call.ownAnswer === 'SUCCEEDED' ||
      (await runtime.providerEvents.hasAppliedConfirmation(tx, operationId)))
  ) {
    return undefined;
  }
  const tookNothing = call.ownAnswer === 'DECLINED' || call.ownAnswer === 'NOT_APPLIED';
  if (tookNothing && call.attempts === 1) return undefined;
  const checked =
    !call.answerExpected &&
    open.length === 0 &&
    items.some((item) => item.resolvedAt !== null && item.resolvedAt >= call.answerPossibleUntil);
  return checked ? undefined : 'EARLIER_REQUEST_UNDECIDED';
}

/**
 * The first earlier request of the same kind that is in the way. A hold is looked for on every
 * payment of the work order, because a new card means a new payment; a raise and a refund on their
 * own payment. `except` is the request about to be sent.
 */
export async function earlierRequestInTheWay(
  runtime: Pick<CommerceRuntime, 'reconciliation' | 'providerEvents' | 'payments' | 'intents'>,
  tx: Transaction,
  operation: GuardedOperation,
  of: Pick<Payment, 'workOrderId'> & { readonly id?: string },
  except?: string,
): Promise<EarlierRequestInTheWay | undefined> {
  const paymentIds =
    operation === 'authorize'
      ? (await runtime.payments.listPaymentsForWorkOrder(tx, of.workOrderId)).map((p) => p.id)
      : of.id === undefined
        ? []
        : [of.id];
  for (const paymentId of paymentIds) {
    for (const intent of await runtime.intents.listIntentsForPayment(tx, paymentId)) {
      if (intent.providerOperation !== operation || intent.operationId === except) continue;
      const reason = await requestInTheWay(runtime, tx, intent);
      if (reason !== undefined) return reason;
    }
  }
  return undefined;
}

/** Refuses a new request of this kind while an earlier one is in the way. */
export async function requireNoEarlierRequest(
  ...args: Parameters<typeof earlierRequestInTheWay>
): Promise<void> {
  const reason = await earlierRequestInTheWay(...args);
  if (reason !== undefined) throw precondition(reason);
}
