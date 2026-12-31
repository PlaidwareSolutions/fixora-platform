import { type Money, add, isZero } from '@fixora/money';
import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import { readPaymentCallStanding } from '@fixora/platform-payments';

import type { Payment, ProviderCallIntent, Refund } from '../../domain/aggregates/model.js';
import { COMMERCE_REFUND_NOT_FOUND } from '../../domain/errors/commerce-errors.js';
import { precondition } from '../../domain/state-machines/common.js';
import {
  giveBackOutside,
  outsideTotal,
  outsideWaiting,
} from '../../domain/state-machines/payment-operations.js';
import { REFUND_POLICY_NAME } from '../../policies/refund.js';
import { closeItem } from './advance.js';
import { requireNoEarlierRequest } from './earlier-requests.js';
import { dealtWithRefusedDispute, returnedOf } from './given-back.js';
import {
  type PaymentCommandData,
  type PaymentCommandInput,
  amountSeen,
  closeOwedRefundItems,
  decidePolicy,
  requireAmountAsSeen,
  respond,
  wireAmount,
} from './payment-commands.js';
import { looksLikeCardNumber, reasonText } from './reason-text.js';
import { intentOfRefund, isDisputeOnlyReported, refundsNotCounted } from './refund-attempts.js';
import { requireEarlierRefundsChecked } from './refund-checks.js';
import {
  amountsStillOwed,
  isRefundCovered,
  outsideRoom,
  refundsNotPaidOf,
} from './refund-cover.js';
import { coverOwedRefunds, openOwedItems } from './refund-owed-again.js';
import {
  type CommandResult,
  type CommerceRuntime,
  type UserActor,
  auditPayment,
  loadPayment,
  notParticipant,
  observed,
  organizationsOf,
  personOf,
  readId,
  requestInvalid,
  requireExpectedVersion,
  userActor,
  personActor,
} from './runtime.js';

/**
 * Money of a refund that the provider did not pay out, given back another way (G-COM-005-40; test money only).
 * Two staff members: one writes down the day, the amount and the reference, another one confirms exactly that
 * record. Fixora moves no money and asks no provider. From the confirmation on so much less is owed for that
 * refund, and so much less can still be refunded; the company's payout stays held, as for any refund. Which way is
 * allowed is an owner's rule that is still open, so no way is asked for.
 *
 * While a record waits for the second person, no refund of the payment is asked for, sent again or sent
 * (`requireNoOutsideRecord`): people first settle whether the customer has that money. So a wrong record can be
 * withdrawn, whatever became of its refund, and no record is written while a refund is on its way.
 *
 * It can also be written down after a refund made by hand was recorded that covers this one (G-COM-005-47): the
 * customer may have got both. It is as if this record had come first, so that refund then covers what else is owed.
 *
 * Whoever may not ask for a refund may not write one down either: every check of `RefundPayment` runs, at both
 * steps. A report that the refund was paid after all opens an item, as for every refund that was not paid.
 */

export interface ProposeRefundOutsideInput extends PaymentCommandInput {
  readonly refundId: unknown;
  readonly amount: unknown;
  readonly givenBackOn: unknown;
  readonly reference: unknown;
  readonly reason: unknown;
}

export interface WithdrawRefundOutsideInput extends PaymentCommandInput {
  readonly refundId: unknown;
  readonly recordId: unknown;
  readonly reason: unknown;
}

export interface ConfirmRefundOutsideInput extends WithdrawRefundOutsideInput {
  /** What this person had on the screen, as a wire amount. Compared when it is sent. */
  readonly amount?: unknown;
}

const DAY_MS = 86_400_000;
const MAX_REFERENCE_LENGTH = 100;

/** A calendar day, `YYYY-MM-DD`: not in the future, and not before the refund was asked for, in any time zone. */
function dayGivenBack(value: unknown, refund: Refund, now: Date): string {
  const day = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/u.test(value) ? value : '';
  const at = new Date(`${day}T00:00:00.000Z`);
  if (Number.isNaN(at.getTime()) || at.toISOString().slice(0, 10) !== day) {
    throw requestInvalid(['given_back_on']);
  }
  const first = refund.requestedAt.getTime() - 2 * DAY_MS;
  if (at.getTime() > now.getTime() || at.getTime() < first) throw requestInvalid(['given_back_on']);
  return day;
}

/** The newest record is the one that waits, so it is later than the earlier ones, also when a clock runs behind. */
const afterNewest = ({ outside }: Refund, now: Date): Date =>
  new Date(Math.max(now.getTime(), (outside?.at(-1)?.proposedAt.getTime() ?? 0) + 1));

/** What staff find that payment by. The rules of a reason, shorter; also never a card number. */
function referenceText(value: unknown): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (
    text === '' ||
    text.length > MAX_REFERENCE_LENGTH ||
    /[\p{Cc}\p{Cf}]/u.test(text) ||
    looksLikeCardNumber(text)
  ) {
    throw requestInvalid(['reference']);
  }
  return text;
}

interface Asked {
  readonly payment: Payment;
  readonly intent: ProviderCallIntent;
  readonly refund: Refund;
  readonly policyVersion: string;
}

/** Never the payer, and never a member of the company the payment pays. */
async function requireNoParty(
  runtime: CommerceRuntime,
  payment: Payment,
  { userId }: UserActor,
): Promise<void> {
  if (userId === payment.payerUserId) throw notParticipant();
  if ((await organizationsOf(runtime, userId)).includes(payment.payeeOrganizationId)) {
    throw notParticipant();
  }
}

/** Everything both steps ask first, and the locks: the refund's request, then the payment. */
async function openStep(
  runtime: CommerceRuntime,
  tx: Transaction,
  actor: UserActor,
  paymentId: string,
  refundId: string,
  expectedVersion: unknown,
): Promise<Asked> {
  const read = await loadPayment(runtime, tx, paymentId);
  requireExpectedVersion(read.version, expectedVersion);
  await requireNoParty(runtime, read, actor);
  const decided = await decidePolicy(runtime, REFUND_POLICY_NAME, read, actor);
  const known = await runtime.payments.listRefunds(tx, paymentId);
  if (!known.some((r) => r.id === refundId)) throw new AppError(COMMERCE_REFUND_NOT_FOUND);
  const { operationId } = await intentOfRefund(runtime, tx, paymentId, refundId);
  const intent = await runtime.intents.lockIntent(tx, operationId);
  const payment = await runtime.payments.lockPayment(tx, paymentId);
  if (intent === undefined || payment === undefined) {
    throw new Error('refund outside: the payment or its request vanished');
  }
  requireExpectedVersion(payment.version, expectedVersion);
  const refund = (await runtime.payments.listRefunds(tx, paymentId)).find((r) => r.id === refundId);
  if (refund === undefined) throw new Error('refund outside: the refund vanished');
  // as `RefundPayment`: the bank may be taking this money back itself
  if (await isDisputeOnlyReported(runtime, tx, payment)) throw precondition('DISPUTE_REPORTED');
  if (await dealtWithRefusedDispute(runtime, tx, payment, actor.userId)) {
    throw precondition('SECOND_PERSON_NEEDED');
  }
  return { payment, intent, refund, policyVersion: String(decided.policyVersion) };
}

/** Whether this amount is still owed for the refund and still fits in the charge, whoever writes it down. */
async function requireOwed(
  runtime: CommerceRuntime,
  tx: Transaction,
  { payment, intent, refund }: Asked,
  amount: Money,
  actor: UserActor,
  /** Who writes it down: the rules about who may ask for a refund are about this person. */
  proposedBy: string,
): Promise<void> {
  const refunds = await runtime.payments.listRefunds(tx, payment.id);
  const intents = await runtime.intents.listIntentsForPayment(tx, payment.id);
  const now = { refunds, ...(await refundsNotPaidOf(runtime, tx, intents)) };
  // one that a staff member closed as not owed is not owed
  const room = outsideRoom(now).get(refund.id);
  const { tookNothing, givenBack } = await refundsNotCounted(runtime, tx, payment.id, refunds);
  giveBackOutside(payment, {
    actor: personOf(actor),
    captures: await runtime.payments.listCaptures(tx, payment.id),
    counted: refunds.filter(
      ({ id }) => id !== refund.id && !tookNothing.has(id) && !givenBack.has(id),
    ),
    refund,
    amount,
    stillOwed: room === undefined ? null : add(room.owed, room.byHand),
    outside: outsideTotal(payment.currency, refunds),
    ...(await returnedOf(runtime, tx, payment)),
  });
  // one that never went to the provider can simply be sent there
  if ((await readPaymentCallStanding(tx, intent.operationId)) === undefined) {
    throw precondition('REFUND_NEVER_SENT');
  }
  await requireNoEarlierRequest(runtime, tx, 'refund', payment);
  await requireEarlierRefundsChecked(runtime, tx, payment, proposedBy);
}

/** `ProposeRefundOutside`: one staff member writes it down. It counts for nothing until another one confirms it. */
export async function proposeRefundOutsideCommand(
  runtime: CommerceRuntime,
  tx: Transaction,
  input: ProposeRefundOutsideInput,
): Promise<CommandResult<PaymentCommandData>> {
  const name = 'ProposeRefundOutside';
  const actor = userActor(input.actor, name);
  const paymentId = readId(input.paymentId, 'payment_id');
  const refundId = readId(input.refundId, 'refund_id');
  return observed(runtime, name, paymentId, async () => {
    const amount = wireAmount(input.amount, 'amount');
    const reference = referenceText(input.reference);
    const reason = reasonText(input.reason);
    const asked = await openStep(runtime, tx, actor, paymentId, refundId, input.expectedVersion);
    const now = runtime.clock();
    const givenBackOn = dayGivenBack(input.givenBackOn, asked.refund, now);
    await requireOwed(runtime, tx, asked, amount, actor, actor.userId);
    const id = runtime.newId();
    await runtime.payments.recordRefundOutside(tx, paymentId, asked.payment.version, {
      id,
      refundId,
      amount,
      givenBackOn,
      reference,
      proposedByUserId: actor.userId,
      proposedAt: afterNewest(asked.refund, now),
    });
    await auditPayment(runtime, tx, {
      actor,
      action: 'payment.refund.outside.propose',
      before: asked.payment,
      after: await loadPayment(runtime, tx, paymentId),
      reason,
      extra: {
        operation_id: asked.intent.operationId,
        refund_id: refundId,
        outside_record_id: id,
        refund_policy_name: REFUND_POLICY_NAME,
        refund_policy_version: asked.policyVersion,
      },
    });
    return respond(runtime, tx, 'changed', paymentId, undefined, { refund_id: refundId });
  });
}

/** `ConfirmRefundOutside`: another staff member confirms exactly the newest record of that refund. */
export async function confirmRefundOutsideCommand(
  runtime: CommerceRuntime,
  tx: Transaction,
  input: ConfirmRefundOutsideInput,
): Promise<CommandResult<PaymentCommandData>> {
  const name = 'ConfirmRefundOutside';
  const actor = userActor(input.actor, name);
  const paymentId = readId(input.paymentId, 'payment_id');
  const refundId = readId(input.refundId, 'refund_id');
  const recordId = readId(input.recordId, 'record_id');
  return observed(runtime, name, paymentId, async () => {
    const reason = reasonText(input.reason);
    const seen = amountSeen(input.amount);
    const asked = await openStep(runtime, tx, actor, paymentId, refundId, input.expectedVersion);
    const { payment, intent, refund } = asked;
    const record = outsideWaiting(refund);
    if (record?.id !== recordId) throw precondition('OUTSIDE_RECORD_REPLACED');
    if (record.proposedByUserId === actor.userId) throw precondition('SECOND_PERSON_NEEDED');
    requireAmountAsSeen(seen, record.amount);
    await requireOwed(runtime, tx, asked, record.amount, actor, record.proposedByUserId);
    // one made by hand that covered this refund can cover another one from here on (G-COM-005-47)
    const covered = await coverOwedRefunds(runtime, tx, paymentId, actor.userId, async () => {
      await runtime.payments.decideRefundOutside(tx, paymentId, payment.version, {
        recordId,
        refundId,
        proposedByUserId: record.proposedByUserId,
        outcome: 'CONFIRMED',
        decidedByUserId: actor.userId,
        decidedAt: runtime.clock(),
      });
    });
    // nothing is left to do for a refund that is given back as a whole
    const refunds = await runtime.payments.listRefunds(tx, paymentId);
    const intents = await runtime.intents.listIntentsForPayment(tx, paymentId);
    const now = { refunds, ...(await refundsNotPaidOf(runtime, tx, intents)) };
    const left = amountsStillOwed(now).get(refundId);
    const closed = [...covered];
    if (left !== undefined && isZero(left)) {
      for (const item of await runtime.reconciliation.listItemsOfOperation(
        tx,
        intent.operationId,
      )) {
        if (item.status !== 'OPEN') continue;
        if (item.kind !== 'PROVIDER_DECLINED' && item.kind !== 'PROVIDER_NOT_APPLIED') continue;
        await closeItem(runtime, tx, item.id, actor.userId);
        closed.push(item.id);
      }
      closed.push(
        ...(await closeOwedRefundItems(
          runtime,
          tx,
          paymentId,
          (owed) => isRefundCovered(owed, now),
          actor.userId,
        )),
      );
    }
    await openOwedItems(runtime, tx, paymentId, personActor(actor));
    await auditPayment(runtime, tx, {
      actor,
      action: 'payment.refund.outside.confirm',
      before: payment,
      after: await loadPayment(runtime, tx, paymentId),
      reason,
      extra: {
        operation_id: intent.operationId,
        refund_id: refundId,
        outside_record_id: recordId,
        proposed_by_user_id: record.proposedByUserId,
        confirmed_by_user_id: actor.userId,
        refund_policy_name: REFUND_POLICY_NAME,
        refund_policy_version: asked.policyVersion,
        ...(closed.length === 0 ? {} : { closed_reconciliation_item_ids: closed.join(',') }),
      },
    });
    return respond(runtime, tx, 'changed', paymentId, undefined, { refund_id: refundId });
  });
}

/**
 * `WithdrawRefundOutside`: a record that is wrong, or that nobody can confirm any more, no longer waits. Whoever
 * wrote it down may do it, or another person who may refund. It never counted and moves no money, so nothing about
 * the refund, a dispute or the policy refuses it. The record and who withdrew it stay.
 */
export async function withdrawRefundOutsideCommand(
  runtime: CommerceRuntime,
  tx: Transaction,
  input: WithdrawRefundOutsideInput,
): Promise<CommandResult<PaymentCommandData>> {
  const name = 'WithdrawRefundOutside';
  const actor = userActor(input.actor, name);
  const paymentId = readId(input.paymentId, 'payment_id');
  const refundId = readId(input.refundId, 'refund_id');
  const recordId = readId(input.recordId, 'record_id');
  return observed(runtime, name, paymentId, async () => {
    const reason = reasonText(input.reason);
    const read = await loadPayment(runtime, tx, paymentId);
    requireExpectedVersion(read.version, input.expectedVersion);
    await requireNoParty(runtime, read, actor);
    const payment = await runtime.payments.lockPayment(tx, paymentId);
    if (payment === undefined) throw new Error(`${name}: the payment vanished`);
    requireExpectedVersion(payment.version, input.expectedVersion);
    const refund = (await runtime.payments.listRefunds(tx, paymentId)).find(
      (r) => r.id === refundId,
    );
    if (refund === undefined) throw new AppError(COMMERCE_REFUND_NOT_FOUND);
    const record = outsideWaiting(refund);
    if (record?.id !== recordId) throw precondition('OUTSIDE_RECORD_REPLACED');
    await runtime.payments.decideRefundOutside(tx, paymentId, payment.version, {
      recordId,
      refundId,
      proposedByUserId: record.proposedByUserId,
      outcome: 'WITHDRAWN',
      decidedByUserId: actor.userId,
      decidedAt: runtime.clock(),
    });
    await auditPayment(runtime, tx, {
      actor,
      action: 'payment.refund.outside.withdraw',
      before: payment,
      after: await loadPayment(runtime, tx, paymentId),
      reason,
      extra: {
        refund_id: refundId,
        outside_record_id: recordId,
        proposed_by_user_id: record.proposedByUserId,
        withdrawn_by_user_id: actor.userId,
      },
    });
    return respond(runtime, tx, 'changed', paymentId, undefined, { refund_id: refundId });
  });
}
