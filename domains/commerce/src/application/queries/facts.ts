import { toWire } from '@fixora/money';
import type { Transaction } from '@fixora/platform-database';
import {
  type ClosedCallRead,
  latestClosedCallRead,
  paymentCallRepeatableUntil,
} from '@fixora/platform-payments';

import type { FalseChargeRead, PayoutRepository } from '../../domain/aggregates/model.js';
import { checkStands } from '../../domain/state-machines/dispute-result.js';
import { isAboutHold } from '../commands/capture-attempts.js';
import { refundsThatTookNothing } from '../commands/earlier-requests.js';
import { isReportToCheck, readStandingOf } from '../commands/false-charge.js';
import { notTakenStanding } from '../commands/not-taken.js';
import { isRefundListAsked, refundListToCheck } from '../commands/refund-checks.js';
import { refundShownPaid } from '../commands/refund-paid.js';
import { readRefundRecord } from '../commands/refund-record.js';
import type { CommerceRuntime } from '../commands/runtime.js';
import { notParticipant } from '../commands/runtime.js';
import type {
  IntentDto,
  NotPaid,
  PaymentFacts,
  RefundShownDto,
  ReportedChargeDto,
  StaffPaymentFacts,
} from './dto.js';
import { type ProviderAnswerDto, providerAnswerOf } from './provider-answer.js';

/**
 * The root, then its children, in one transaction (the FIX-COM-003 D-22 read order), one statement
 * at a time on the caller's transaction. An unknown payment is the non-participant answer.
 */
export async function readPaymentFacts(
  runtime: CommerceRuntime,
  tx: Transaction,
  paymentId: string,
): Promise<PaymentFacts> {
  const payment = await runtime.payments.loadPayment(tx, paymentId);
  if (payment === undefined) throw notParticipant();
  const authorizations = await runtime.payments.listAuthorizations(tx, paymentId);
  const captures = await runtime.payments.listCaptures(tx, paymentId);
  const refunds = await runtime.payments.listRefunds(tx, paymentId);
  const intents = await runtime.intents.listIntentsForPayment(tx, paymentId);
  const keptHoldDecisions = await runtime.keptHolds.listDecisions(tx, paymentId);
  return Object.freeze({
    payment,
    authorizations,
    captures,
    refunds,
    intents,
    keptHoldDecisions,
    reportedChargeConfirmed: await runtime.keptHolds.isReportedChargeConfirmed(tx, paymentId),
    refundsNotPaid: await refundsNotPaidOf(runtime, tx, intents),
  });
}

/**
 * The refunds whose requests ended while the provider paid nothing, a declined one included. Not one about which
 * two answers disagree now, or that the provider last showed as still on its way: nobody can say then that it is
 * still owed.
 */
export async function refundsNotPaidOf(
  runtime: CommerceRuntime,
  tx: Transaction,
  intents: PaymentFacts['intents'],
): Promise<ReadonlyMap<string, NotPaid>> {
  const [paymentId] = intents.map((i) => i.paymentId);
  const found = new Map<string, NotPaid>();
  if (paymentId === undefined) return found;
  const tookNothing = await refundsThatTookNothing(runtime, tx, paymentId, { andDeclined: true });
  for (const { refundId, operationId } of intents) {
    if (refundId === null || !tookNothing.has(refundId)) continue;
    if ((await readRefundRecord(runtime, tx, operationId)).mayStillBePaid) continue;
    const items = await runtime.reconciliation.listItemsOfOperation(tx, operationId);
    const open = items.filter((item) => item.status === 'OPEN');
    if (open.some((item) => item.kind === 'PROVIDER_ANSWER_CONFLICT')) continue;
    found.set(refundId, open.length > 0 ? 'OWED' : 'CLOSED');
  }
  return found;
}

/** The newest read of any request about the hold: an older one is not confirmed any more. */
function newestReadOfHold(
  intents: PaymentFacts['intents'],
  reads: ReadonlyMap<string, ClosedCallRead>,
): ClosedCallRead | undefined {
  let newest: ClosedCallRead | undefined;
  for (const intent of intents.filter(isAboutHold)) {
    const read = reads.get(intent.operationId);
    if (read !== undefined && (newest === undefined || read.readAt > newest.readAt)) newest = read;
  }
  return newest;
}

/** A charge that only a report tells of, on an ended payment or a kept hold, or a doubt about one that waits. */
async function reportedChargeOf(
  runtime: CommerceRuntime,
  tx: Transaction,
  { payment, intents }: PaymentFacts,
  reads: ReadonlyMap<string, ClosedCallRead>,
): Promise<ReportedChargeDto | null> {
  const toCheck = await isReportToCheck(runtime, tx, payment);
  const newest = newestReadOfHold(intents, reads);
  let asked: string | null = null;
  let read: ClosedCallRead | undefined;
  let kept: FalseChargeRead | undefined;
  for (const intent of intents) {
    const latest = reads.get(intent.operationId);
    const forTwo =
      latest === undefined ? undefined : await runtime.keptHolds.loadFalseChargeRead(tx, latest.id);
    const waitsForTwo = forTwo !== undefined && !forTwo.confirmed && latest?.id === newest?.id;
    // while the payment waits, one person confirms what a read shows, unless it was kept for two
    if (!waitsForTwo && !(toCheck && intent.providerOperation === 'authorize')) continue;
    // the newest answer about the hold is the one to confirm, whichever request it was asked for
    if (asked !== null && !waitsForTwo) continue;
    if ((await readStandingOf(runtime, tx, intent)) !== 'ASK') continue;
    asked = intent.operationId;
    read = waitsForTwo ? latest : undefined;
    kept = waitsForTwo ? forTwo : undefined;
  }
  if (!toCheck && asked === null) return null;
  const shown =
    kept === undefined ? null : kept.result === 'CHARGED' ? 'CHARGED' : (read?.ofHold ?? 'GONE');
  const charged = shown === 'CHARGED' ? (read?.holdCharge ?? read?.fact)?.amount : undefined;
  return Object.freeze({
    operation_id: asked,
    read_by_user_id: kept?.readByUserId ?? null,
    shown,
    charged_amount: charged === undefined || charged === null ? null : toWire(charged),
  });
}

/** Each request that may never have arrived, and what the newest read of it showed (G-COM-002-16). */
async function notTakenOf(
  runtime: CommerceRuntime,
  tx: Transaction,
  intents: PaymentFacts['intents'],
): Promise<ReadonlyMap<string, NonNullable<IntentDto['not_taken']>>> {
  const found = new Map<string, NonNullable<IntentDto['not_taken']>>();
  for (const intent of intents) {
    if ((await notTakenStanding(runtime, tx, intent)) === 'NO') continue;
    const until = await paymentCallRepeatableUntil(tx, intent.operationId);
    if (until === undefined) continue;
    const check = await runtime.intents.latestNotTakenCheck(tx, intent.operationId);
    found.set(
      intent.operationId,
      Object.freeze({
        possible_from: until.toISOString(),
        read:
          check === undefined
            ? null
            : Object.freeze({
                id: check.id,
                nothing_taken: check.nothingTaken,
                hold_gone: check.holdGone,
                read_at: check.startedAt.toISOString(),
                read_by_user_id: check.readByUserId,
              }),
      }),
    );
  }
  return found;
}

/** Each refund that its newest read shows as paid, for a person to confirm (`refund-paid.ts`). */
async function refundsShownOf(
  runtime: CommerceRuntime,
  tx: Transaction,
  { payment, intents, refunds }: PaymentFacts,
  reads: ReadonlyMap<string, ClosedCallRead>,
): Promise<ReadonlyMap<string, RefundShownDto>> {
  const found = new Map<string, RefundShownDto>();
  for (const intent of intents) {
    const read = reads.get(intent.operationId);
    if (intent.providerOperation !== 'refund' || read === undefined) continue;
    if (refunds.find((r) => r.id === intent.refundId)?.status === 'COMPLETED') continue;
    const shown = await refundShownPaid(runtime, tx, { payment, intent, refunds, read });
    const amount = shown?.fact.amount ?? null;
    if (shown === undefined || amount === null || !shown.confirmable) continue;
    found.set(
      intent.operationId,
      Object.freeze({
        amount: toWire(amount),
        needs_second_person: shown.needsTwo,
        read_by_user_id: shown.readByUserId,
      }),
    );
  }
  return found;
}

/** An engineering bound on the payouts of one payment (it has one per payee share). */
export const PAYMENT_PAYOUT_LIMIT = 50;

export interface StaffPaymentRuntime extends CommerceRuntime {
  readonly payoutRecords: PayoutRepository;
}

export async function readStaffPaymentFacts(
  runtime: StaffPaymentRuntime,
  tx: Transaction,
  paymentId: string,
): Promise<StaffPaymentFacts> {
  const facts = await readPaymentFacts(runtime, tx, paymentId);
  const splits = await runtime.payments.listFeeSplits(tx, paymentId);
  const items = await runtime.reconciliation.listReconciliationItemsForPayment(tx, paymentId);
  const itemSubjects = await runtime.reconciliation.listItemSubjectsForPayment(tx, paymentId);
  const disputes = await runtime.payments.listDisputes(tx, paymentId);
  const latest = await runtime.providerEvents.latestDisputeCheck(tx, paymentId);
  const disputeCheck =
    latest === null
      ? null
      : {
          ...latest,
          stands: checkStands(
            latest,
            await runtime.providerEvents.listDisputeReports(tx, paymentId),
          ),
        };
  const payouts = await runtime.payoutRecords.listPayoutsOfPayment(
    tx,
    paymentId,
    PAYMENT_PAYOUT_LIMIT + 1,
  );
  const answers = new Map<string, ProviderAnswerDto>();
  const reads = new Map<string, ClosedCallRead>();
  for (const intent of facts.intents) {
    if (intent.providerOperation !== 'adjustAuthorization') {
      const read = await latestClosedCallRead(tx, intent.operationId);
      if (read !== undefined) reads.set(intent.operationId, read);
    }
    answers.set(
      intent.operationId,
      await providerAnswerOf(tx, {
        operationId: intent.operationId,
        operation: intent.providerOperation,
        amount: intent.amount,
        resolved: intent.resolution !== null,
      }),
    );
  }
  // while its refund is not recorded as paid, the ordinary question about it reads the list too
  const listOf = await refundListToCheck(runtime, tx, facts.payment);
  const aboutList = facts.intents.find((intent) => intent.operationId === listOf);
  const refundListToAsk =
    aboutList !== undefined && (await isRefundListAsked(runtime, tx, aboutList))
      ? aboutList.operationId
      : null;
  return Object.freeze({
    ...facts,
    refundListToAsk,
    reportedCharge: await reportedChargeOf(runtime, tx, facts, reads),
    splits,
    items,
    itemSubjects,
    disputes,
    disputeCheck,
    paymentPayouts: payouts.slice(0, PAYMENT_PAYOUT_LIMIT),
    payoutsTruncated: payouts.length > PAYMENT_PAYOUT_LIMIT,
    answers,
    reads,
    notTaken: await notTakenOf(runtime, tx, facts.intents),
    refundsShown: await refundsShownOf(runtime, tx, facts, reads),
  });
}
