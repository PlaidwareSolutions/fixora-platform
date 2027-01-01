import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import { readPaymentCallStanding } from '@fixora/platform-payments';

import { COMMERCE_REFUND_NOT_FOUND } from '../../domain/errors/commerce-errors.js';
import { precondition } from '../../domain/state-machines/common.js';
import {
  replacedRefunds,
  withdrawUnsentRefund,
} from '../../domain/state-machines/payment-operations.js';
import { closeItem } from './advance.js';
import { closeRefundItem } from './refund-owed-again.js';
import { type PaymentCommandData, type PaymentCommandInput, respond } from './payment-commands.js';
import { reasonText } from './reason-text.js';
import { intentOfRefund } from './refund-attempts.js';
import { wasRefundSaidPaid } from './refund-record.js';
import {
  type CommandResult,
  type CommerceRuntime,
  auditPayment,
  loadPayment,
  notParticipant,
  observed,
  organizationsOf,
  personOf,
  readId,
  requireExpectedVersion,
  userActor,
} from './runtime.js';

export interface WithdrawUnsentRefundInput extends PaymentCommandInput {
  readonly refundId: unknown;
  readonly reason: unknown;
}

/**
 * `WithdrawUnsentRefund` (G-COM-005-13, test money only): a staff member withdraws a refund whose
 * request Fixora closed before it was ever sent, with a reason. It becomes `FAILED`, stops counting
 * against what can still be refunded, and its open item is closed. The provider is not asked: there is
 * nothing it could know.
 *
 * The request is locked, then the payment: the order of a claim and of a report. A claim writes the
 * record of its call before it takes the request's lock, and is undone when the request is closed. So
 * either the call's record is seen here, or nothing can be sent any more.
 */
export async function withdrawUnsentRefundCommand(
  runtime: CommerceRuntime,
  tx: Transaction,
  input: WithdrawUnsentRefundInput,
): Promise<CommandResult<PaymentCommandData>> {
  const name = 'WithdrawUnsentRefund';
  const actor = userActor(input.actor, name);
  const paymentId = readId(input.paymentId, 'payment_id');
  const refundId = readId(input.refundId, 'refund_id');
  return observed(runtime, name, paymentId, async () => {
    const reason = reasonText(input.reason);
    const read = await loadPayment(runtime, tx, paymentId);
    requireExpectedVersion(read.version, input.expectedVersion);
    // never the payer, and never a member of the company the payment pays, as for a refund sent again
    if (actor.userId === read.payerUserId) throw notParticipant();
    const organizations = await organizationsOf(runtime, actor.userId);
    if (organizations.includes(read.payeeOrganizationId)) throw notParticipant();
    const known = await runtime.payments.listRefunds(tx, paymentId);
    const own = known.find((r) => r.id === refundId);
    if (own === undefined) throw new AppError(COMMERCE_REFUND_NOT_FOUND);
    // Fixora never asked for it, so there is no request to send again or to withdraw
    if (own.isFound) throw precondition('REFUND_NOT_REQUESTED');
    const { operationId } = await intentOfRefund(runtime, tx, paymentId, refundId);
    const intent = await runtime.intents.lockIntent(tx, operationId);
    const payment = await runtime.payments.lockPayment(tx, paymentId);
    if (intent === undefined || payment === undefined) {
      throw new Error(`${name}: the payment or its request vanished`);
    }
    requireExpectedVersion(payment.version, input.expectedVersion);
    const refunds = await runtime.payments.listRefunds(tx, paymentId);
    // it holds the amount of the refunds it replaced: one that is reported as paid and does not count
    // (the report named another reference, so it joined no call) must not lose that hold
    let paidReported = await wasRefundSaidPaid(runtime, tx, operationId);
    for (const replaced of replacedRefunds(refunds, refundId)) {
      if (replaced.status !== 'FAILED') continue;
      const { operationId: earlier } = await intentOfRefund(runtime, tx, paymentId, replaced.id);
      if (await wasRefundSaidPaid(runtime, tx, earlier)) paidReported = true;
    }
    const { change, failure } = withdrawUnsentRefund(payment, {
      actor: personOf(actor),
      refunds,
      refundId,
      standing: {
        requestOpen: intent.resolution === null,
        sent: (await readPaymentCallStanding(tx, operationId)) !== undefined,
        paidReported,
      },
      withdrawnAt: runtime.clock(),
    });
    // an earlier refund whose place it had taken is owed again, and a person is told of it
    const { closed, openedItemIds } = await closeRefundItem(
      runtime,
      tx,
      intent,
      { type: 'user', id: actor.userId },
      async () => {
        const item =
          intent.reconciliationItemId === null
            ? undefined
            : await runtime.reconciliation.loadReconciliationItem(tx, intent.reconciliationItemId);
        const itemId = item?.status === 'OPEN' ? item.id : null;
        if (itemId !== null) await closeItem(runtime, tx, itemId, actor.userId);
        const saved = await runtime.payments.savePayment(tx, change);
        await runtime.payments.failRefund(tx, paymentId, saved.version, failure);
        return itemId;
      },
    );
    await auditPayment(runtime, tx, {
      actor,
      action: 'payment.refund.withdraw',
      before: payment,
      after: await loadPayment(runtime, tx, paymentId),
      reason,
      extra: {
        operation_id: operationId,
        refund_id: refundId,
        closed_reconciliation_item_id: closed,
        ...(openedItemIds.length === 0
          ? {}
          : { opened_reconciliation_item_ids: openedItemIds.join(',') }),
      },
    });
    return respond(runtime, tx, 'changed', paymentId, undefined, { refund_id: refundId });
  });
}
