import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import { COMMERCE_REFUND_NOT_FOUND } from '../../domain/errors/commerce-errors.js';
import { precondition } from '../../domain/state-machines/common.js';
import {
  outsideTotal,
  retryDeclinedRefund,
} from '../../domain/state-machines/payment-operations.js';
import { REFUND_POLICY_NAME } from '../../policies/refund.js';
import { closeItem } from './advance.js';
import {
  type PaymentCommandData,
  type PaymentCommandInput,
  closeOwedRefundItems,
  decidePolicy,
  recordIntent,
  respond,
} from './payment-commands.js';
import { requireNoEarlierRequest } from './earlier-requests.js';
import { requireEarlierRefundsChecked } from './refund-checks.js';
import { amountsStillOwed, refundsNotPaidOf } from './refund-cover.js';
import { closeDeclinedItems, openOwedItems } from './refund-owed-again.js';
import { reasonText } from './reason-text.js';
import { dealtWithRefusedDispute, returnedOf } from './given-back.js';
import {
  intentOfRefund,
  isDisputeOnlyReported,
  readRefundStanding,
  refundsNotCounted,
  requireNoOutsideRecord,
} from './refund-attempts.js';
import {
  type CommandResult,
  type CommerceRuntime,
  auditPayment,
  handOver,
  loadPayment,
  notParticipant,
  observed,
  organizationsOf,
  personActor,
  personOf,
  readId,
  requireExpectedVersion,
  requireProviders,
  userActor,
} from './runtime.js';

export interface RetryDeclinedRefundInput extends PaymentCommandInput {
  readonly refundId: unknown;
  readonly reason: unknown;
}

/**
 * `RetryDeclinedRefund` (FIX-COM-005; OD-COM-003-03, test money only): a staff member sends a refund
 * again after the provider declined it, for the same amount and with a reason. In one transaction the
 * declined refund becomes `FAILED`, so it no longer counts, and a new refund with its own operation id
 * replaces it. Nothing does this on its own.
 *
 * The earlier intent is locked, then the payment: the order of a report and of a claim. Two staff
 * members at once give one new refund: the second one's version is stale.
 */
export async function retryDeclinedRefundCommand(
  runtime: CommerceRuntime,
  tx: Transaction,
  input: RetryDeclinedRefundInput,
): Promise<CommandResult<PaymentCommandData>> {
  const name = 'RetryDeclinedRefund';
  const actor = userActor(input.actor, name);
  const paymentId = readId(input.paymentId, 'payment_id');
  const refundId = readId(input.refundId, 'refund_id');
  return observed(runtime, name, paymentId, async () => {
    const reason = reasonText(input.reason);
    requireProviders(runtime);
    const read = await loadPayment(runtime, tx, paymentId);
    requireExpectedVersion(read.version, input.expectedVersion);
    // never the payer, and never a member of the company the payment pays
    if (actor.userId === read.payerUserId) throw notParticipant();
    const organizations = await organizationsOf(runtime, actor.userId);
    if (organizations.includes(read.payeeOrganizationId)) throw notParticipant();
    const decided = await decidePolicy(runtime, REFUND_POLICY_NAME, read, actor);
    const known = await runtime.payments.listRefunds(tx, paymentId);
    const own = known.find((r) => r.id === refundId);
    if (own === undefined) throw new AppError(COMMERCE_REFUND_NOT_FOUND);
    // Fixora never asked for it, so there is no request to send again or to withdraw
    if (own.isFound) throw precondition('REFUND_NOT_REQUESTED');
    const { operationId } = await intentOfRefund(runtime, tx, paymentId, refundId);
    const declined = await runtime.intents.lockIntent(tx, operationId);
    const payment = await runtime.payments.lockPayment(tx, paymentId);
    if (declined === undefined || payment === undefined) {
      throw new Error(`${name}: the payment or its request vanished`);
    }
    requireExpectedVersion(payment.version, input.expectedVersion);
    // G-COM-005-2, G-COM-002-26, as RefundPayment: a dispute was reported and nobody dealt with it
    if (await isDisputeOnlyReported(runtime, tx, payment)) {
      throw precondition('DISPUTE_REPORTED');
    }
    if (await dealtWithRefusedDispute(runtime, tx, payment, actor.userId)) {
      throw precondition('SECOND_PERSON_NEEDED');
    }
    await requireNoOutsideRecord(runtime, tx, payment);
    const refunds = await runtime.payments.listRefunds(tx, paymentId);
    // G-COM-002-23, as RefundPayment: one that ended without reaching the provider does not count
    // RS-16: nor does another declined one that others give back
    const { tookNothing, givenBack } = await refundsNotCounted(runtime, tx, paymentId, refunds, {
      userId: actor.userId,
    });
    const intents = await runtime.intents.listIntentsForPayment(tx, paymentId);
    const now = { refunds, ...(await refundsNotPaidOf(runtime, tx, intents)) };
    const asked = retryDeclinedRefund(payment, {
      actor: personOf(actor),
      captures: await runtime.payments.listCaptures(tx, paymentId),
      refunds: refunds.filter(
        ({ id }) => id === refundId || !(tookNothing.has(id) || givenBack.has(id)),
      ),
      refundId,
      standing: await readRefundStanding(runtime, tx, {
        paymentId,
        refunds,
        refundId,
        userId: actor.userId,
      }),
      stillOwed: amountsStillOwed(now).get(refundId) ?? null,
      requestedAt: runtime.clock(),
      ...(await returnedOf(runtime, tx, payment)),
      outside: outsideTotal(payment.currency, refunds),
    });
    // G-COM-002-14: another refund of this payment may still be paid; this one was proven declined
    // The guard comes before the item is closed below: a closed item counts as a person's check, so a
    // refund sent twice would pass it. The rule above, "sent exactly once", already refuses that case
    await requireNoEarlierRequest(runtime, tx, 'refund', payment);
    await requireEarlierRefundsChecked(runtime, tx, payment, actor.userId);
    const saved = await runtime.payments.savePayment(tx, asked.change);
    const failed = await runtime.payments.failRefund(tx, paymentId, saved.version, asked.failure);
    const { refund } = await runtime.payments.requestRefund(tx, paymentId, failed.rootVersion, {
      ...asked.refund,
      id: runtime.newId(),
    });
    const intent = await recordIntent(runtime, tx, {
      paymentId,
      command: 'RefundPayment',
      amount: refund.amount,
      refundId: refund.id,
      askedByUserId: actor.userId,
    });
    // after the new request: these items are closed because of it, and not as not owed
    const item =
      declined.reconciliationItemId === null
        ? undefined
        : await runtime.reconciliation.loadReconciliationItem(tx, declined.reconciliationItemId);
    const closed = item?.status === 'OPEN' ? item.id : null;
    if (closed !== null) await closeItem(runtime, tx, closed, actor.userId);
    await closeDeclinedItems(runtime, tx, declined.operationId, actor.userId);
    const owed = await closeOwedRefundItems(
      runtime,
      tx,
      paymentId,
      (earlier) => earlier.id === refundId,
      actor.userId,
    );
    await openOwedItems(runtime, tx, paymentId, personActor(actor));
    await handOver(runtime, tx, name, [], personActor(actor), [
      { kind: 'REFUND_REQUESTED', paymentId, refundId: refund.id },
    ]);
    await auditPayment(runtime, tx, {
      actor,
      action: 'payment.refund.retry',
      before: payment,
      after: await loadPayment(runtime, tx, paymentId),
      reason,
      extra: {
        operation_id: intent.operationId,
        refund_id: refund.id,
        retried_operation_id: declined.operationId,
        failed_refund_id: refundId,
        closed_reconciliation_item_id: closed ?? owed[0] ?? null,
        refund_policy_name: REFUND_POLICY_NAME,
        refund_policy_version: decided.policyVersion,
      },
    });
    return respond(runtime, tx, 'changed', paymentId, intent, { refund_id: refund.id });
  });
}
