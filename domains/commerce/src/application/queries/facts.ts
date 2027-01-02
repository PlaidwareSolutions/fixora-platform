import { equals, isZero, toWire, zero } from '@fixora/money';
import type { Transaction } from '@fixora/platform-database';
import {
  type ClosedCallRead,
  isClosedCallReadReplaced,
  latestClosedCallRead,
  paymentCallRepeatableUntil,
} from '@fixora/platform-payments';

import type { FalseChargeRead } from '../../domain/aggregates/model.js';
import { checkStands } from '../../domain/state-machines/dispute-result.js';
import {
  isHoldKnownOver,
  isWholeRefundOfCaptured,
} from '../../domain/state-machines/payment-operations.js';
import { PAYMENT_STATES_CHARGED } from '../../domain/value-objects/vocabulary.js';
import {
  isCaptureAttempt,
  isReplacedHoldFreed,
  isReplacedHoldRelease,
} from '../commands/capture-attempts.js';
import { isEverSaidCharged } from '../commands/ended-payments.js';
import {
  areDisputesCounted,
  disputeReturnOf,
  leftAsideForDisputes,
} from '../commands/given-back.js';
import { isFoundBesideAnother, needsEveryHold, showsOwnHoldGone } from '../commands/every-hold.js';
import {
  holdOfRequest,
  holdsToCheck,
  isDisputedChargeDenied,
  isNeverConfirmed,
  isReportToCheck,
  readStandingOf,
} from '../commands/false-charge.js';
import { holdsOf } from '../commands/holds.js';
import { notTakenStanding } from '../commands/not-taken.js';
import { holdInDoubt, isNumberOfOtherCharge } from '../commands/provider-record.js';
import { isPaidSince, isRefundListAsked, listRequestOf } from '../commands/refund-checks.js';
import {
  foundRefundsInQuestion,
  paidOnceMore,
  isRefundInQuestion,
  showsRecordedFailed,
} from '../commands/refund-failed.js';
import { amountsStillOwed, outsideRoom, refundsNotPaidOf } from '../commands/refund-cover.js';
import { refundShownPaid } from '../commands/refund-paid.js';
import type { CommerceRuntime } from '../commands/runtime.js';
import {
  isAnyReportedSince,
  readOfHold,
  severalHoldsOf,
  unsettledHoldsOf,
} from '../commands/several-holds.js';
import { notParticipant } from '../commands/runtime.js';
import type {
  IntentDto,
  PaymentFacts,
  RefundShownDto,
  ReportedChargeDto,
  StaffPaymentFacts,
} from './dto.js';
import { type AlertViewRuntime, outsideOfPaymentItems } from './alert-view.js';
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
  const now = { refunds, ...(await refundsNotPaidOf(runtime, tx, intents)) };
  const inQuestion = new Set([
    ...(await foundRefundsInQuestion(runtime, tx, payment)),
    ...(await paidOnceMore(runtime, tx, payment, refunds)),
  ]);
  for (const refund of refunds) {
    const intent = intents.find((i) => i.refundId === refund.id);
    if (intent !== undefined && (await isRefundInQuestion(runtime, tx, payment, refund, intent))) {
      inQuestion.add(refund.id);
    }
  }
  const owed = amountsStillOwed(now);
  const recordedChargeJob = await runtime.keptHolds.recordedChargeJob(tx, paymentId);
  const recorded = recordedChargeJob !== null;
  const disputesCounted = await areDisputesCounted(runtime, tx, payment);
  const chargeInDoubt =
    payment.state === 'AUTHORIZED' && (await isEverSaidCharged(runtime, tx, payment));
  return Object.freeze({
    payment,
    authorizations,
    captures,
    refunds,
    intents,
    keptHoldDecisions,
    chargeInDoubt,
    holdEnded:
      payment.state === 'AUTHORIZED' &&
      !chargeInDoubt &&
      isHoldKnownOver(authorizations, runtime.clock()),
    recordedChargeJob,
    decisionCarriedOut:
      recordedChargeJob === 'ENDED'
        ? await decisionCarriedOut(runtime, tx, { payment, captures, intents, keptHoldDecisions })
        : await runtime.keptHolds.chargedDecision(tx, paymentId),
    disputesCounted,
    disputeReturn: disputesCounted
      ? await disputeReturnOf(runtime, tx, payment)
      : zero(payment.currency),
    otherPaymentCharged:
      recorded &&
      (await runtime.payments.listPaymentsForWorkOrder(tx, payment.workOrderId)).some(
        (other) =>
          other.id !== paymentId &&
          !other.besideLive &&
          PAYMENT_STATES_CHARGED.includes(other.state),
      ),
    refundsNotPaid: now.notPaid,
    refundsInQuestion: inQuestion,
    refundsCovered: new Set([...owed].filter(([, left]) => isZero(left)).map(([id]) => id)),
    refundsStillOwed: owed,
    refundsRoomByHand: new Map([...outsideRoom(now)].filter(([, room]) => !isZero(room.byHand))),
    refundsGivenBack: new Set(refunds.filter((r) => isPaidSince(r, now)).map((r) => r.id)),
  });
}

/** `PaymentFacts.decisionCarriedOut` of a charge that two people recorded for an ended job. */
async function decisionCarriedOut(
  runtime: CommerceRuntime,
  tx: Transaction,
  facts: Pick<PaymentFacts, 'payment' | 'captures' | 'intents' | 'keptHoldDecisions'>,
): Promise<string | null> {
  const charged = facts.captures[0]?.amount;
  if (charged === undefined) return null;
  // the request whose read the two people confirmed: another decision of the same amount is not the one
  const confirmed = await runtime.keptHolds.recordedChargeRequest(tx, facts.payment.id);
  const asked = facts.intents.find((intent) => intent.operationId === confirmed);
  const decision = facts.keptHoldDecisions.find(({ id }) => id === asked?.keptHoldDecisionId);
  if (asked === undefined || decision === undefined) return null;
  const { id, status, charge } = decision;
  if (status !== 'DECIDED' && status !== 'NOT_CHARGED') return null;
  if (charge === null || !equals(charge.amount, charged)) return null;
  // made by the other request that its number had carried: nobody here decided that one
  return (await isNumberOfOtherCharge(runtime, tx, asked)) ? null : id;
}

const NOBODY_CAN_ASK: ReportedChargeDto = Object.freeze({
  operation_id: null,
  read_by_user_id: null,
  shown: null,
  charged_amount: null,
});

/**
 * A charge that only a report tells of, on an ended payment or a kept hold, or a doubt about one that waits. A
 * payment with several holds can have more than one: they are told of one after the other, first the one whose read
 * waits for a second person, unless that confirmation needs the other hold settled (ADR-0023 RH-14).
 */
async function reportedChargeOf(
  runtime: CommerceRuntime,
  tx: Transaction,
  { payment, intents, captures }: PaymentFacts,
  reads: ReadonlyMap<string, ClosedCallRead>,
): Promise<ReportedChargeDto | null> {
  const toCheck = await isReportToCheck(runtime, tx, payment);
  const holds = await holdsOf(runtime, tx, payment);
  const said = await holdsToCheck(runtime, tx, payment);
  const charged = PAYMENT_STATES_CHARGED.includes(payment.state);
  const recorded = captures.map((charge) => charge.providerReference);
  let asked: string | null = null;
  let holdsToSettle: number | undefined;
  let read: ClosedCallRead | undefined;
  let kept: FalseChargeRead | undefined;
  for (const intent of intents) {
    const latest = reads.get(intent.operationId);
    const forTwo =
      latest === undefined ? undefined : await runtime.keptHolds.loadFalseChargeRead(tx, latest.id);
    // every request about one hold is answered by the same record, so only its newest read counts
    const about = (holdOfRequest(holds, intent)?.requests ?? [intent]).map((r) => r.operationId);
    const waitsForTwo =
      forTwo !== undefined &&
      !forTwo.confirmed &&
      latest !== undefined &&
      !(await isClosedCallReadReplaced(tx, latest.id, about));
    const isSaid = said.some((hold) =>
      hold.madeBy.some((request) => request.operationId === intent.operationId),
    );
    // while the payment waits, one person confirms what a read shows, unless it was kept for two
    // one of several holds that one request made, each settled by itself (ADR-0023 RH-16)
    const several = await severalHoldsOf(runtime, tx, payment, intent);
    if (!waitsForTwo && !isSaid && several.length === 0) continue;
    // the newest answer about the hold is the one to confirm, whichever request it was asked for
    if (asked !== null && (!waitsForTwo || kept !== undefined)) continue;
    if ((await readStandingOf(runtime, tx, intent)) !== 'ASK') continue;
    // whatever this read showed, the second person's confirmation is always refused: the page offers nothing
    if (waitsForTwo && (await isNeverConfirmed(runtime, tx, payment, intent, forTwo.result))) {
      return NOBODY_CAN_ASK;
    }
    // that the charge took nothing is confirmed only once no other hold is in doubt, so that one comes first
    const own = holdOfRequest(holds, intent)?.reference;
    if (
      waitsForTwo &&
      isCaptureAttempt(intent) &&
      forTwo.result === 'FALSE' &&
      said.some((hold) => hold.reference !== own)
    ) {
      continue;
    }
    const ofHold =
      several.length === 0 || latest === undefined
        ? undefined
        : await readOfHold(tx, intent, latest.id);
    const isOlderNews =
      ofHold !== undefined &&
      (await isAnyReportedSince(runtime, tx, payment, intent, several, ofHold.readOrder, recorded));
    // a read from before the dispute is not an answer to it: the provider is asked again
    const confirmable =
      waitsForTwo &&
      !isOlderNews &&
      !(await isDisputedChargeDenied(
        runtime,
        tx,
        payment,
        intent,
        forTwo.result,
        ofHold?.reference ?? null,
      ));
    asked = intent.operationId;
    holdsToSettle =
      several.length === 0
        ? undefined
        : (await unsettledHoldsOf(runtime, tx, payment, intent)).length;
    // a second charge beside a recorded one: nobody can confirm it here, and staff are told what was shown
    const second = !waitsForTwo && forTwo === undefined && charged && latest?.ofHold === 'CHARGED';
    read = confirmable || second ? latest : undefined;
    kept = confirmable ? forTwo : undefined;
  }
  if (!toCheck && asked === null) {
    return (await isHoldBeyondReading(runtime, tx, intents)) ? NOBODY_CAN_ASK : null;
  }
  const shown =
    kept === undefined
      ? read === undefined
        ? null
        : 'CHARGED'
      : kept.result === 'CHARGED'
        ? 'CHARGED'
        : (read?.ofHold ?? 'GONE');
  const amount = shown === 'CHARGED' ? (read?.holdCharge ?? read?.fact)?.amount : undefined;
  return Object.freeze({
    operation_id: asked,
    read_by_user_id: kept?.readByUserId ?? null,
    shown,
    charged_amount: amount === undefined || amount === null ? null : toWire(amount),
    ...(holdsToSettle === undefined ? {} : { holds_to_settle: holdsToSettle }),
  });
}

/**
 * A hold about which the provider's words do not fit together, and that no read settles (G-COM-005-29): two holds
 * are named, or one without its name, or the number was used for another kind of request.
 */
async function isHoldBeyondReading(
  runtime: CommerceRuntime,
  tx: Transaction,
  intents: PaymentFacts['intents'],
): Promise<boolean> {
  for (const intent of intents) {
    if ((await holdInDoubt(runtime, tx, intent)) === undefined) continue;
    if ((await readStandingOf(runtime, tx, intent)) !== 'NO') continue;
    if ((await notTakenStanding(runtime, tx, intent)) === 'NO') return true;
  }
  return false;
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
        every_hold: await needsEveryHold(runtime, tx, intent),
        read:
          check === undefined
            ? null
            : Object.freeze({
                id: check.id,
                nothing_taken: check.nothingTaken,
                hold_gone: showsOwnHoldGone(intent, check),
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
  { payment, intents, refunds, captures, recordedChargeJob }: PaymentFacts,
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
    // RS-7: the whole charge, given back for a part of it: no command records that yet
    const recordedCharge = recordedChargeJob !== null;
    if (isWholeRefundOfCaptured(payment, { captures, refunds, amount, recordedCharge })) continue;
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

/** Each recorded refund that its newest read shows as failed, for a second person to confirm. */
async function refundsFailedOf(
  runtime: CommerceRuntime,
  tx: Transaction,
  { intents, refunds }: PaymentFacts,
  reads: ReadonlyMap<string, ClosedCallRead>,
): Promise<StaffPaymentFacts['refundsFailed']> {
  const found = new Map<string, { readonly read_by_user_id: string }>();
  for (const { operationId, refundId } of intents) {
    const read = reads.get(operationId);
    const refund = refunds.find((r) => r.id === refundId);
    if (read === undefined || refund === undefined || !showsRecordedFailed(read, refund)) continue;
    const check = await runtime.providerEvents.loadRefundCheckOfRead(tx, read.id);
    if (check !== undefined) {
      found.set(operationId, Object.freeze({ read_by_user_id: check.readByUserId }));
    }
  }
  return found;
}

/** An engineering bound on the payouts of one payment (it has one per payee share). */
export const PAYMENT_PAYOUT_LIMIT = 50;

export type StaffPaymentRuntime = AlertViewRuntime;

export async function readStaffPaymentFacts(
  runtime: StaffPaymentRuntime,
  tx: Transaction,
  paymentId: string,
): Promise<StaffPaymentFacts> {
  // before everything else: what a report says is saved together with its item, so one that comes from here on is
  // seen in the items at the end (`one-moment.ts`), and the page never shows its alert beside what was true before it
  const items = await runtime.reconciliation.listReconciliationItemsForPayment(tx, paymentId);
  const facts = await readPaymentFacts(runtime, tx, paymentId);
  const splits = await runtime.payments.listFeeSplits(tx, paymentId);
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
    const read = await latestClosedCallRead(tx, intent.operationId);
    if (read !== undefined) reads.set(intent.operationId, read);
    answers.set(
      intent.operationId,
      await providerAnswerOf(tx, {
        operationId: intent.operationId,
        operation: intent.providerOperation,
        amount: intent.amount,
        resolved: intent.resolution !== null,
        // the page then says that nobody knows, and offers the looks for two people (G-COM-005-51)
        forTwo: await isFoundBesideAnother(runtime, tx, intent),
      }),
    );
  }
  // while its refund is not recorded as paid, the ordinary question about it reads the list too
  const listOf = await listRequestOf(runtime, tx, facts.payment);
  const aboutList = facts.intents.find((intent) => intent.operationId === listOf);
  const refundListToAsk =
    aboutList !== undefined && (await isRefundListAsked(runtime, tx, aboutList))
      ? aboutList.operationId
      : null;
  const freedReplacedHolds = new Set<string>();
  for (const intent of facts.intents) {
    if (!isReplacedHoldRelease(intent)) continue;
    if (await isReplacedHoldFreed(runtime, tx, facts.payment, intent)) {
      freedReplacedHolds.add(intent.operationId);
    }
  }
  return Object.freeze({
    ...facts,
    refundListToAsk,
    foundRefunds: await runtime.providerEvents.listFoundRefunds(tx, facts.payment.id),
    failedFoundRefunds: await runtime.providerEvents.listFailedFoundLooks(tx, facts.payment.id),
    platformFeeReading:
      (await runtime.providerEvents.latestPlatformFee(tx, facts.payment.id)) ?? null,
    reportedCharge: await reportedChargeOf(runtime, tx, facts, reads),
    unmatchedReportItems: await runtime.reconciliation.listOpenItemsAboutHolds(tx, {
      provider: facts.payment.provider,
      // recorded holds only: what an answer or a report names for a request may be the hold of another payment
      holdReferences: facts.authorizations.flatMap(({ providerReference }) =>
        providerReference === null ? [] : [providerReference],
      ),
    }),
    splits,
    items,
    itemsOutside: await outsideOfPaymentItems(runtime, tx, facts.payment, facts.intents, items),
    itemSubjects,
    disputes,
    disputeEvents: new Set(reports.map((report) => report.id)),
    disputeCheck,
    disputeLeftAside: await leftAsideForDisputes(runtime, tx, facts.payment),
    paymentPayouts: payouts.slice(0, PAYMENT_PAYOUT_LIMIT),
    payoutsTruncated: payouts.length > PAYMENT_PAYOUT_LIMIT,
    answers,
    reads,
    notTaken: await notTakenOf(runtime, tx, facts.intents),
    refundsShown: await refundsShownOf(runtime, tx, facts, reads),
    refundsFailed: await refundsFailedOf(runtime, tx, facts, reads),
    freedReplacedHolds,
  });
}
