import { toWire, zero } from '@fixora/money';
import type { Transaction } from '@fixora/platform-database';
import {
  type ClosedCallRead,
  isClosedCallReadReplaced,
  latestClosedCallRead,
} from '@fixora/platform-payments';

import type { FalseChargeRead, PayoutRepository } from '../../domain/aggregates/model.js';
import { checkStands } from '../../domain/state-machines/dispute-result.js';
import { PAYMENT_STATES_CHARGED } from '../../domain/value-objects/vocabulary.js';
import { isAboutHold } from '../commands/capture-attempts.js';
import { areDisputesCounted, disputeReturnOf } from '../commands/given-back.js';
import { isReportToCheck, readStandingOf } from '../commands/false-charge.js';
import { isRefundListAsked, refundListToCheck } from '../commands/refund-checks.js';
import type { CommerceRuntime } from '../commands/runtime.js';
import { notParticipant } from '../commands/runtime.js';
import type { PaymentFacts, ReportedChargeDto, StaffPaymentFacts } from './dto.js';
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
  const recordedChargeJob = await runtime.keptHolds.recordedChargeJob(tx, paymentId);
  const recorded = recordedChargeJob !== null;
  return Object.freeze({
    payment,
    authorizations,
    captures,
    refunds,
    intents,
    keptHoldDecisions,
    recordedChargeJob,
    disputeReturn: recorded ? await disputeReturnOf(runtime, tx, payment) : zero(payment.currency),
    otherPaymentCharged:
      recorded &&
      (await runtime.payments.listPaymentsForWorkOrder(tx, payment.workOrderId)).some(
        (other) =>
          other.id !== paymentId &&
          !other.besideLive &&
          PAYMENT_STATES_CHARGED.includes(other.state),
      ),
  });
}

/** The newest read of any request about the hold, in the order in which `confirmRead` asks for it. */
async function newestReadOfHold(
  tx: Transaction,
  intents: PaymentFacts['intents'],
  reads: ReadonlyMap<string, ClosedCallRead>,
): Promise<ClosedCallRead | undefined> {
  const aboutHold = intents.filter(isAboutHold).map((intent) => intent.operationId);
  for (const operationId of aboutHold) {
    const read = reads.get(operationId);
    if (read !== undefined && !(await isClosedCallReadReplaced(tx, read.id, aboutHold)))
      return read;
  }
  return undefined;
}

/** A charge that only a report tells of, on an ended payment or a kept hold, or a doubt about one that waits. */
async function reportedChargeOf(
  runtime: CommerceRuntime,
  tx: Transaction,
  { payment, intents }: PaymentFacts,
  reads: ReadonlyMap<string, ClosedCallRead>,
): Promise<ReportedChargeDto | null> {
  const toCheck = await isReportToCheck(runtime, tx, payment);
  const newest = await newestReadOfHold(tx, intents, reads);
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
  const reports = await runtime.providerEvents.listDisputeReports(tx, paymentId);
  const latest = await runtime.providerEvents.latestDisputeCheck(tx, paymentId);
  const disputeCheck = latest === null ? null : { ...latest, stands: checkStands(latest, reports) };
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
  const disputesCounted = await areDisputesCounted(runtime, tx, facts.payment);
  return Object.freeze({
    ...facts,
    disputeReturn: disputesCounted
      ? await disputeReturnOf(runtime, tx, facts.payment)
      : facts.disputeReturn,
    disputesCounted,
    refundListToAsk,
    reportedCharge: await reportedChargeOf(runtime, tx, facts, reads),
    splits,
    items,
    itemSubjects,
    disputes,
    disputeEvents: new Set(reports.map((report) => report.id)),
    disputeCheck,
    paymentPayouts: payouts.slice(0, PAYMENT_PAYOUT_LIMIT),
    payoutsTruncated: payouts.length > PAYMENT_PAYOUT_LIMIT,
    answers,
    reads,
  });
}
