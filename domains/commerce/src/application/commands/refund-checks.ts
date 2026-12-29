import { equals } from '@fixora/money';
import type { Transaction } from '@fixora/platform-database';
import {
  type KeptClosedCallRead,
  type PaymentCallStanding,
  type RefundListAnswer,
  readPaymentCallStanding,
} from '@fixora/platform-payments';

import type {
  Payment,
  ProviderCallIntent,
  Refund,
  RefundCheck,
} from '../../domain/aggregates/model.js';
import { type Precondition, precondition } from '../../domain/state-machines/common.js';
import type { CommerceEventActor } from '../ports/ports.js';
import { wasRefundSaidPaid } from './refund-record.js';
import type { CommerceRuntime } from './runtime.js';

/**
 * A second refund only when it is certain that the earlier one paid nothing (FIX-COM-005 box 2;
 * G-COM-005-13 point 5, G-COM-002-23). A provider can refuse or decline a refund and pay it all the same,
 * at once or later, and the refund it keeps may name no request of Fixora. So the answer to the request is
 * no proof, and neither is an item that one person closed. What counts is a check: a staff member asks the
 * provider about that request and for every refund of the payment. When the outcome was ever in doubt, another
 * staff member than the one who checked asks for the new refund.
 */

/** What a staff member's question about a closed refund brought: the request, and every refund. */
export interface RefundCheckInput {
  /** The database's clock, before the provider was asked for either. */
  readonly startedAt: Date;
  readonly listed: RefundListAnswer;
}

/** The refunds that took money at the provider, or still may. */
const mayHavePaid = (listed: RefundListAnswer) =>
  listed.complete ? listed.refunds.filter((r) => r.status !== 'DECLINED') : [];

const isRecorded =
  (refunds: readonly Refund[]) =>
  (shown: ReturnType<typeof mayHavePaid>[number]): boolean =>
    shown.status === 'SUCCEEDED' &&
    refunds.some(
      (r) =>
        r.status === 'COMPLETED' &&
        r.providerReference === shown.providerReference &&
        r.amount.currency === shown.amount.currency &&
        equals(r.amount, shown.amount),
    );

/**
 * Whether the provider shows that this request paid nothing and that every refund it paid is one Fixora
 * recorded. Anything else is not clear: a read that failed or could not be read, a list that is not whole,
 * a refund that is pending, one Fixora does not know, or a recorded one that the provider does not show.
 */
export function isRefundCheckClear(
  read: Pick<KeptClosedCallRead, 'finding' | 'showed' | 'failureCode'>,
  listed: RefundListAnswer,
  refunds: readonly Refund[],
): boolean {
  if (read.failureCode !== null || read.finding === 'SUCCEEDED' || read.showed !== null) {
    return false;
  }
  return isEveryRefundKnown(listed, refunds);
}

/** Whether the provider's whole list holds exactly the refunds that Fixora recorded as paid. */
export function isEveryRefundKnown(listed: RefundListAnswer, refunds: readonly Refund[]): boolean {
  if (!listed.complete) return false;
  const shown = mayHavePaid(listed);
  const recorded = refunds.filter((r) => r.status === 'COMPLETED');
  return shown.length === recorded.length && shown.every(isRecorded(recorded));
}

/**
 * Keeps the check in the transaction that keeps the read. Only a person's question is one. Answers whether
 * the provider keeps a paid or pending refund that Fixora has no record of, so that a person is told. The
 * caller holds the intent's lock; the payment is locked here, as every report about a refund locks it.
 */
export async function keepRefundCheck(
  runtime: Pick<CommerceRuntime, 'payments' | 'providerEvents'>,
  tx: Transaction,
  intent: Pick<ProviderCallIntent, 'operationId' | 'paymentId'>,
  actor: CommerceEventActor,
  read: KeptClosedCallRead,
  { startedAt, listed }: RefundCheckInput,
): Promise<{ readonly unknownRefund: boolean }> {
  await runtime.payments.lockPayment(tx, intent.paymentId);
  const refunds = await runtime.payments.listRefunds(tx, intent.paymentId);
  if (actor.type === 'user') {
    await runtime.providerEvents.recordRefundCheck(tx, {
      providerReadId: read.readId,
      paymentId: intent.paymentId,
      operationId: intent.operationId,
      readByUserId: actor.id,
      clear: isRefundCheckClear(read, listed, refunds),
      startedAt,
    });
  }
  return { unknownRefund: !mayHavePaid(listed).every(isRecorded(refunds)) };
}

/**
 * Whether the provider itself refused or declined this refund, at its only attempt, and nothing ever said
 * anything else: no report that it was paid, no report of a refund that no request is known for since it
 * was asked for, and no check that was not clear. The answer alone is no proof, but with a clear check the
 * provider's answer and its record agree.
 */
async function wasPlainlyRefused(
  runtime: Pick<CommerceRuntime, 'providerEvents'>,
  tx: Transaction,
  intent: Pick<ProviderCallIntent, 'operationId' | 'createdAt'>,
  call: PaymentCallStanding,
  checks: readonly RefundCheck[],
  reported: Date | null,
): Promise<boolean> {
  return (
    (call.ownAnswer === 'DECLINED' || call.ownAnswer === 'NOT_APPLIED') &&
    call.attempts === 1 &&
    checks.every((check) => check.clear) &&
    (reported === null || reported < intent.createdAt) &&
    !(await wasRefundSaidPaid(runtime, tx, intent.operationId))
  );
}

/**
 * Why an earlier refund that was sent and is not recorded as paid still stands in the way, or `undefined`.
 * Its newest check must be clear and must count: it began after the request could no longer be answered,
 * and after the newest report of a refund that no request of Fixora is known for, because such a report may
 * be about this payment, whoever closed its item.
 *
 * Who may have made that check depends on what is known. Anybody, for a refund the provider plainly
 * refused. A person other than the one who asks for the new refund, for one whose outcome was ever in
 * doubt. `askedBy` is `null` when nobody is known, and then no other person can be told apart.
 */
async function refundCheckInTheWay(
  runtime: Pick<CommerceRuntime, 'providerEvents'>,
  tx: Transaction,
  payment: Pick<Payment, 'provider'>,
  refund: Pick<Refund, 'status'>,
  intent: Pick<ProviderCallIntent, 'operationId' | 'createdAt' | 'notTakenAt'>,
  askedBy: string | null,
): Promise<
  Extract<Precondition, 'EARLIER_REFUND_NOT_CHECKED' | 'SECOND_PERSON_NEEDED'> | undefined
> {
  if (refund.status === 'COMPLETED') return undefined;
  const call = await readPaymentCallStanding(tx, intent.operationId);
  // never sent: it cannot have been paid
  if (call === undefined) return undefined;
  const reported = await runtime.providerEvents.latestUnplacedRefundReportAt(tx, payment.provider);
  // two people saw at the provider that it never arrived (G-COM-002-16), and nothing was said since
  if (
    intent.notTakenAt !== null &&
    (reported === null || reported < intent.notTakenAt) &&
    !(await wasRefundSaidPaid(runtime, tx, intent.operationId))
  ) {
    return undefined;
  }
  // newest first
  const checks = await runtime.providerEvents.listRefundChecks(tx, intent.operationId);
  const clearBy: string[] = [];
  for (const check of checks) {
    if (!check.clear || check.startedAt <= call.answerPossibleUntil) break;
    if (reported !== null && check.startedAt <= reported) break;
    clearBy.push(check.readByUserId);
  }
  if (clearBy.length === 0) return 'EARLIER_REFUND_NOT_CHECKED';
  if (await wasPlainlyRefused(runtime, tx, intent, call, checks, reported)) return undefined;
  return askedBy !== null && clearBy.some((userId) => userId !== askedBy)
    ? undefined
    : 'SECOND_PERSON_NEEDED';
}

/**
 * The first earlier refund of the payment that still needs a check. Asked last, because its answer says
 * what to do: when a person asks for a refund, and in the claim just before the send, because news can
 * arrive in between. So nothing is refunded while anything may have been paid that Fixora does not know
 * of, and the limit of the refunds rests on that. `except` is the request about to be sent. The state of
 * the payment plays no part: a refund of an ended payment follows the same rule.
 */
export async function uncheckedRefundInTheWay(
  runtime: Pick<CommerceRuntime, 'payments' | 'intents' | 'providerEvents'>,
  tx: Transaction,
  payment: Pick<Payment, 'id' | 'provider'>,
  by: { readonly askedBy: string | null; readonly except?: string },
): ReturnType<typeof refundCheckInTheWay> {
  const refunds = await runtime.payments.listRefunds(tx, payment.id);
  for (const intent of await runtime.intents.listIntentsForPayment(tx, payment.id)) {
    if (intent.providerOperation !== 'refund' || intent.operationId === by.except) continue;
    const refund = refunds.find((r) => r.id === intent.refundId);
    if (refund === undefined) throw new Error('uncheckedRefundInTheWay: a request with no refund');
    const reason = await refundCheckInTheWay(runtime, tx, payment, refund, intent, by.askedBy);
    if (reason !== undefined) return reason;
  }
  return undefined;
}

/** Refuses a new refund of the payment while an earlier one still needs a check. */
export async function requireEarlierRefundsChecked(
  runtime: Pick<CommerceRuntime, 'payments' | 'intents' | 'providerEvents'>,
  tx: Transaction,
  payment: Pick<Payment, 'id' | 'provider'>,
  askedBy: string,
): Promise<void> {
  const reason = await uncheckedRefundInTheWay(runtime, tx, payment, { askedBy });
  if (reason !== undefined) throw precondition(reason);
}
