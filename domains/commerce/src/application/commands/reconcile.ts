import { type Transaction, VERSION_CONFLICT } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import {
  type EventOrder,
  type ClosedCallRead,
  type PaymentProviderFact,
  isClosedCallReadReplaced,
  latestClosedCallRead,
  listOwnAnswers,
  readPaymentCall,
  readPaymentCallStanding,
} from '@fixora/platform-payments';

import type {
  CustomerReferenceIntent,
  Payment,
  ItemSettlement,
  Payout,
  PayoutReleaseIntent,
  ProviderCallIntent,
  ReconciliationItem,
  RecordedChargeJob,
  Refund,
  RequestReport,
} from '../../domain/aggregates/model.js';
import {
  COMMERCE_INTENT_NOT_FOUND,
  COMMERCE_RECONCILIATION_NOT_APPLICABLE,
} from '../../domain/errors/commerce-application-errors.js';
import {
  COMMERCE_PAYMENT_NOT_FOUND,
  COMMERCE_RECONCILIATION_ITEM_NOT_FOUND,
} from '../../domain/errors/commerce-errors.js';
import {
  type PaymentResult,
  endRefusedRelease,
  confirmReportedCharge,
  endUnchargedPayment,
  outsideTotal,
  recordFoundRefund,
  takeBackRefund,
  endUntakenAuthorization,
  isHoldReplaced,
} from '../../domain/state-machines/payment-operations.js';
import { precondition } from '../../domain/state-machines/common.js';
import { PAYMENT_STATES_CHARGED } from '../../domain/value-objects/vocabulary.js';
import { toPaymentDto } from '../queries/dto.js';
import { readPaymentFacts } from '../queries/facts.js';
import { listMoneyItems } from './customer-items.js';
import { paymentFactsNow } from '../queries/one-moment.js';
import {
  applyFact,
  applyResult,
  closeItem,
  keepItemOfNextHold,
  openReconciliation,
  openUnlinkedItem,
} from './advance.js';
import {
  conflictsAbout,
  isCaptureAttempt,
  isReplacedHoldRelease,
  itemsAbout,
  tookNothing,
} from './capture-attempts.js';
import { differingCapture, showsDifference } from './capture-check.js';
import {
  type SettlementStep,
  evidenceOfItem,
  lockItemAsRead,
  settledBy,
  twoNeededFor,
} from './alert-settlement.js';
import {
  AWAITS_PERSON,
  chargedFeeRule,
  holdInDoubt,
  holdReadForGone,
  holdReportedSince,
  isMadeHoldContradicted,
  isHoldReportedCharged,
  isHoldUnnamed,
  isNumberOfOtherCharge,
  isShownDoneOnly,
  itemsAboutRequest,
  mayStillBePaid,
  reportDisagreesWithRead,
  stillTellsOfOtherRequest,
  pendingHoldReference,
} from './provider-record.js';
import type { PaymentCommandData } from './payment-commands.js';
import type { PayoutRuntime } from './payout-commands.js';
import { isOutcomeUndecided, isPayoutContested } from './payout-outcome.js';
import { isStuck } from './payout-stuck.js';
import {
  isEverSaidCharged,
  isHoldEverSaidCharged,
  neverChargedAndLapsed,
} from './ended-payments.js';
import {
  holdOfRequest,
  holdToCheckOf,
  isLastSignOfChargedHold,
  isOtherHoldSaidCharged,
  isChargeOfOther,
  readStandingOf,
  openItemsAboutHold,
  recordedChargeFor,
  waitsForWrongHold,
} from './false-charge.js';
import { type PaymentHold, holdsOf, makesHold, referencesOf, releaseSaidCharged } from './holds.js';
import { requireNoEarlierRequest } from './earlier-requests.js';
import { isUndecidedCharge } from './ended-job-charge.js';
import {
  isFoundBesideAnother,
  isClosedBeforeNews,
  isStrayHoldReported,
  showsOwnHoldGone,
} from './every-hold.js';
import { KEPT_HOLD_ITEM, endOpenDecision } from './kept-hold-end.js';
import { hasJudged } from './judged.js';
import { isReadLateEnough, isSaidToHaveArrived, notTakenStanding } from './not-taken.js';
import { reasonText } from './reason-text.js';
import { isDisputeOnlyReported, requireNoOutsideRecord } from './refund-attempts.js';
import {
  isRefundListAsked,
  isRefundListInDoubt,
  uncheckedRefundInTheWay,
} from './refund-checks.js';
import { isRefundUndecided } from './refund-found.js';
import {
  foundRefundsSaidFailed,
  lastAlertsOfFoundRefunds,
  isRecordedRefundSaidFailed,
  showsRecordedFailed,
} from './refund-failed.js';
import {
  closeRefundItem,
  coverOwedRefunds,
  openOwedItems,
  takeOutRefund,
} from './refund-owed-again.js';
import { refundShownPaid } from './refund-paid.js';
import { wasRefundSaidPaid } from './refund-record.js';
import {
  closingOfChargeItem,
  isLastSignOfEndedCharge,
  isLastSignOfStuckRequest,
  isUndecidedHold,
} from './stuck-requests.js';
import { returnedOf } from './given-back.js';
import {
  isAnyReportedSince,
  readOfHold,
  severalHoldsOf,
  unsettledHoldsOf,
} from './several-holds.js';
import { isSignOfHeldPayout, tellOfHeldPayouts } from './held-payouts.js';
import { isSignOfUndecidedPay } from './undecided-pay.js';
import { type JobEnd, chargeTookNothing, jobEndOf, readReleaseStanding } from './hold-release.js';
import { keepConfirmer } from './confirmers.js';
import { type CustomerReferenceRuntime, endSpareCustomerAsk, mayEndUntaken } from './held-asks.js';
import {
  type CommandResult,
  type CommerceRuntime,
  type UserActor,
  auditPayment,
  handOver,
  loadPayment,
  notParticipant,
  observed,
  organizationsOf,
  personActor,
  readId,
  requestInvalid,
  requireExpectedVersion,
  requireProviders,
  userActor,
} from './runtime.js';

/**
 * `ReconcilePayment` for the payment's own provider calls (FIX-COM-002 plan D-6; ADR-0019 PC-5,
 * PC-5a option B; OD-W6-08 option A, OD-W6-25 option A). Staff only, with two factors within 15
 * minutes (the route). Nobody sets a state by hand: a person either asks for the provider's own
 * record to be read (`READ`, after the commit), or confirms a fact that a read established
 * (`CONFIRM`), which the FIX-COM-003 rules then apply with that person as the confirmer.
 *
 * G-COM-005-13, G-COM-005-12 (ADR-0019 PC-5, second and third amendment of 2026-12-24): both also serve
 * a refund or a charge whose request ended without a result and which the provider made after all.
 * `READ` keeps what the provider shows; `CONFIRM` names that read (`provider_read_id`) and records it.
 *
 * G-COM-005-15 (the fourth amendment, 2026-12-25): and a hold the provider made for another amount than
 * asked. Once a read showed that this hold is gone, `CONFIRM` of it ends the payment. G-COM-005-14: the
 * same for the hold of a payment that waits for its charge. G-COM-004-1: and for the hold of an ended job
 * whose release the provider refused. FIX-COM-005 box 4: when the provider shows that hold as charged, the
 * charge is taken into the record; and a report of a charge that is false is set aside by a second person. For the
 * kept hold of an ended job that second person also takes a charge into the record that the report told of, and
 * for a payment that waits whatever does not fit together (`readNeedsTwo`).
 *
 * G-COM-002-16 (FIX-COM-005 box 2): a request whose answer was lost and that never arrived. `READ` keeps what
 * proves it, and `CONFIRM_NOT_TAKEN` by another person closes the request as one that took nothing.
 *
 * FIX-COM-005 box 4: `RECORD_FOUND_REFUND` by another person records a refund that Fixora never asked for and that
 * the provider's list shows (`refund-found.ts`). It names what was found, as `CONFIRM_NOT_TAKEN` names its read.
 * When a later look at the list shows it as failed, `TAKE_BACK_FOUND_REFUND` takes that record back (G-COM-005-42).
 */
export const RECONCILE_ACTIONS = Object.freeze([
  'READ',
  'CONFIRM',
  'SEND_AGAIN',
  'CONFIRM_NOT_TAKEN',
  'RECORD_FOUND_REFUND',
  'TAKE_BACK_FOUND_REFUND',
] as const);
export type ReconcileAction = (typeof RECONCILE_ACTIONS)[number];

export interface ReconcilePaymentInput {
  readonly actor: unknown;
  readonly paymentId: unknown;
  readonly operationId: unknown;
  readonly action: unknown;
  readonly reason: unknown;
  /** CONFIRM of a refund or charge whose request ended without a result: the read being confirmed. */
  readonly providerReadId?: unknown;
  readonly expectedVersion?: unknown;
}

const notApplicable = (reason: string): AppError =>
  new AppError(COMMERCE_RECONCILIATION_NOT_APPLICABLE, { details: { reason } });

async function intentOf(
  runtime: CommerceRuntime,
  tx: Transaction,
  paymentId: string,
  operationId: string,
  action: ReconcileAction,
  /** The person names a read to confirm. */
  namesRead: boolean,
): Promise<{ readonly intent: ProviderCallIntent; readonly byRead: boolean }> {
  // review M2: FOR UPDATE, so a CONFIRM and an advance decide the item one after the other
  const intent = await runtime.intents.lockIntent(tx, operationId);
  if (intent?.paymentId !== paymentId) throw new AppError(COMMERCE_INTENT_NOT_FOUND);
  // an open request goes the ordinary way, but for a charge whose hold a person read (G-COM-005-12)
  if (intent.resolution === null && !namesRead) return { intent, byRead: false };
  const standing = await readStandingOf(runtime, tx, intent);
  if (intent.resolution === null) return { intent, byRead: standing === 'ASK' };
  if (standing === 'ANSWER_EXPECTED') throw notApplicable('OPEN');
  if (
    standing === 'NO' &&
    !(
      action === 'READ' &&
      ((await isRefundListAsked(runtime, tx, intent)) ||
        // a hold whose number had carried another request, and that nothing names (G-COM-005-29)
        (await notTakenStanding(runtime, tx, intent)) !== 'NO')
    )
  ) {
    throw notApplicable('RESOLVED');
  }
  return { intent, byRead: true };
}

/** The items about this request; refused to whoever closed one about its contradicting answers. */
async function itemsNotJudgedBy(
  runtime: CommerceRuntime,
  tx: Transaction,
  intent: ProviderCallIntent,
  actor: UserActor,
): Promise<readonly ReconciliationItem[]> {
  const about = await itemsAboutRequest(runtime, tx, intent);
  if (about.some((i) => i.kind === 'PROVIDER_ANSWER_CONFLICT' && hasJudged(i, actor.userId))) {
    throw notApplicable('SECOND_PERSON_NEEDED');
  }
  return about;
}

/**
 * The open items this person's confirmation settles, or one opened for it. Whoever judged a doubt about
 * this request does not also record its result.
 */
async function itemsToSettle(
  runtime: CommerceRuntime,
  tx: Transaction,
  intent: ProviderCallIntent,
  actor: UserActor,
): Promise<readonly [string, ...string[]]> {
  const about = await itemsNotJudgedBy(runtime, tx, intent, actor);
  const [first, ...others] = about.filter((i) => i.status === 'OPEN').map((i) => i.id);
  if (first !== undefined) return [first, ...others];
  return [
    await openUnlinkedItem(runtime, tx, intent, 'CONFIRMATION_REQUIRED', {
      actor: personActor(actor),
    }),
  ];
}

interface ConfirmReadInput {
  readonly actor: UserActor;
  readonly payment: Payment;
  readonly intent: ProviderCallIntent;
  readonly reason: string;
  readonly providerReadId: string | null;
  /** What became of the job, asked before any lock, when the answer needs it; else `null`. */
  readonly jobEnd: JobEnd | null;
}

/**
 * CONFIRM of a hold of another amount than asked (G-COM-005-15), or of one in doubt: its answer and report
 * disagree, or its request number had already carried another request (G-COM-005-29). The read this person saw
 * showed it gone, so the payment ends and a card may be entered again. When it was made in place of an earlier
 * hold, the payment stands on that one and does not end: only the request is settled, and the homeowner may ask
 * again (ADR-0023 RH-14). The word of a person alone is never
 * enough: without such a read, or when a report told of the hold since, nothing moves. When something ever told
 * of a charge of it, and always for a hold in doubt, a second person confirms the read (`readForTwo`). No card was declined, so nothing is
 * announced about the homeowner.
 */
async function confirmHoldGone(
  runtime: CommerceRuntime,
  tx: Transaction,
  input: ConfirmReadInput,
  read: ClosedCallRead,
): Promise<CommandResult<PaymentCommandData>> {
  const { actor, payment, intent } = input;
  const holdReference =
    (await holdReadForGone(runtime, tx, intent)) ??
    (await pendingHoldReference(runtime, tx, intent));
  if (holdReference === undefined || read.finding !== 'DECLINED') {
    throw notApplicable('NOTHING_TO_CONFIRM');
  }
  // the customer may have paid with this hold: once that was reported, one person's read does not answer it
  const readBy = await readForTwo(runtime, tx, input, read);
  if (await isHoldReportedCharged(runtime, tx, intent)) throw notApplicable('CHARGE_REPORTED');
  if (
    await holdReportedSince(runtime, tx, {
      provider: payment.provider,
      intent,
      holdReference,
      readOrder: read.readOrder,
    })
  ) {
    throw notApplicable('REPORT_DISAGREES');
  }
  // no known order of reports puts the doubt after the read (its open item keeps them); if one did, nobody kept
  // the read for two people, so it is read again
  if (readBy === null && (await holdInDoubt(runtime, tx, intent)) !== undefined) {
    throw notApplicable('REPORT_DISAGREES');
  }
  // another hold was reported that names no request: this one that is gone says nothing about it (G-COM-005-15).
  // For a new hold in place of an earlier one no payment ends, and no look at every hold would settle it (EH-14)
  if (
    intent.providerOperation === 'authorize' &&
    (await isStrayHoldReported(runtime, tx, payment, intent))
  ) {
    throw notApplicable('REPORT_DISAGREES');
  }
  if (intent.resolution === null) {
    // the call's own answer was lost or never came: the request is closed with a person, never as applied. The item
    // that the read opened is the request's own from now on; a second one would stay open
    const [itemId] = await itemsToSettle(runtime, tx, intent, actor);
    if (intent.reconciliationItemId === null) {
      await runtime.intents.linkReconciliationItem(tx, intent.operationId, itemId);
    }
    const linked = { ...intent, reconciliationItemId: intent.reconciliationItemId ?? itemId };
    await openReconciliation(runtime, tx, linked, 'CONFIRMATION_REQUIRED', {
      resolve: true,
      actor: personActor(actor),
    });
  }
  if (intent.providerOperation === 'replaceAuthorization') {
    const items = await itemsToSettle(runtime, tx, intent, actor);
    const extra = readBy === null ? {} : { read_by_user_id: readBy };
    const result = await settled(runtime, tx, input, read, items, extra);
    await keepItemOfNextHold(
      runtime,
      tx,
      await loadPayment(runtime, tx, payment.id),
      personActor(actor),
    );
    return result;
  }
  return endPayment(
    runtime,
    tx,
    input,
    read,
    endUntakenAuthorization(payment, { basis: 'WRONG_HOLD_GONE' }),
    readBy,
  );
}

/**
 * CONFIRM that a hold was made which the provider had answered with "pending" (G-COM-005-44): the read this person
 * saw showed it on the card, with exactly the amount asked for. It is recorded as its answer would have been. When
 * the job has ended meanwhile, the regular check frees it like every other hold. Nothing is recorded once a report
 * said something else, or anything told of a charge or a dispute of it.
 */
async function confirmHoldMade(
  runtime: CommerceRuntime,
  tx: Transaction,
  input: ConfirmReadInput,
  read: ClosedCallRead,
): Promise<CommandResult<PaymentCommandData>> {
  const { actor, payment, intent } = input;
  const fact = read.holdMade;
  const holdReference = fact?.providerReference ?? null;
  if (fact === null || holdReference === null) throw notApplicable('NOTHING_TO_CONFIRM');
  if (await isHoldReportedCharged(runtime, tx, intent)) throw notApplicable('CHARGE_REPORTED');
  if (
    (await isMadeHoldContradicted(runtime, tx, {
      provider: payment.provider,
      intent,
      holdReference,
      readOrder: read.readOrder,
    })) ||
    (intent.providerOperation === 'authorize' &&
      (await isStrayHoldReported(runtime, tx, payment, intent)))
  ) {
    throw notApplicable('REPORT_DISAGREES');
  }
  const items = await itemsToSettle(runtime, tx, intent, actor);
  const applied = await applyFact(runtime, tx, intent, fact, {
    source: { kind: 'RECONCILIATION', reconciliationItemId: items[0] },
    confirmer: { kind: 'PERSON', userId: actor.userId },
  });
  if (applied === 'ALREADY_APPLIED' || applied === 'DIFFERS') throw notApplicable('RESOLVED');
  await closeAsApplied(runtime, tx, intent);
  await handOver(
    runtime,
    tx,
    intent.command,
    applied.transitions,
    personActor(actor),
    applied.facts,
  );
  const result = await settled(runtime, tx, input, read, items);
  await keepItemOfNextHold(
    runtime,
    tx,
    await loadPayment(runtime, tx, payment.id),
    personActor(actor),
  );
  return result;
}

/** A request that is still open is closed as done: what it asked for is what the person confirmed. */
async function closeAsApplied(
  runtime: CommerceRuntime,
  tx: Transaction,
  { operationId, resolution }: ProviderCallIntent,
): Promise<void> {
  if (resolution !== null) return;
  await runtime.intents.resolveIntent(tx, operationId, {
    resolution: 'APPLIED',
    resolvedAt: runtime.clock(),
  });
}

/**
 * CONFIRM that a hold is gone which a new one took the place of, and whose release was answered with "pending"
 * (G-COM-005-44). It was to be freed, so its request is done. The payment does not move.
 */
async function confirmReplacedHoldFreed(
  runtime: CommerceRuntime,
  tx: Transaction,
  input: ConfirmReadInput,
  read: ClosedCallRead,
): Promise<CommandResult<PaymentCommandData>> {
  const { actor, payment, intent } = input;
  if (read.finding !== 'DECLINED') throw notApplicable('NOTHING_TO_CONFIRM');
  if (await releaseReportedSince(runtime, tx, input, read, 'DECLINED')) {
    throw notApplicable('REPORT_DISAGREES');
  }
  const holds = await holdsOf(runtime, tx, payment);
  const hold = holdOfRequest(holds, intent);
  if (hold === undefined || (await isThisHoldSaidCharged(runtime, tx, payment, hold, holds))) {
    throw notApplicable('CHARGE_REPORTED');
  }
  const items = await itemsToSettle(runtime, tx, intent, actor);
  await closeAsApplied(runtime, tx, intent);
  return settled(runtime, tx, input, read, items);
}

/**
 * CONFIRM that the hold of a payment that waits for its charge is gone (G-COM-005-14): the read this
 * person saw showed it cancelled, so nothing was charged and nothing can be any more. The payment ends and
 * a card may be entered again. When anything ever said that the hold was charged, a second person confirms the
 * read (`readForTwo`); one person alone moves nothing.
 */
async function confirmHoldEnded(
  runtime: CommerceRuntime,
  tx: Transaction,
  input: ConfirmReadInput,
  read: ClosedCallRead,
): Promise<CommandResult<PaymentCommandData>> {
  const { actor, payment, intent } = input;
  const readBy = await readForTwo(runtime, tx, input, read);
  if (await isEverSaidCharged(runtime, tx, payment)) throw notApplicable('CHARGE_REPORTED');
  const captures = await runtime.payments.listCaptures(tx, payment.id);
  const ended = endUnchargedPayment(payment, { basis: 'HOLD_GONE', captures });
  if (intent.resolution === null) {
    // the charge's own answer was lost: the request is closed with a person, never as applied
    await openReconciliation(runtime, tx, intent, 'CONFIRMATION_REQUIRED', {
      resolve: true,
      actor: personActor(actor),
    });
  }
  // no hold is left to charge: a newer proposal is over
  await endOpenDecision(runtime, tx, payment.id, intent.keptHoldDecisionId);
  return endPayment(runtime, tx, input, read, ended, readBy);
}

/**
 * The second person's confirmation that this read shows no charge: every report about this hold from before it no
 * longer counts. What was said about another hold of the payment stays (ADR-0023 RH-14). Never when a charge of the hold was disputed, when it was reported again since the read began, or when
 * something else still says it. Answers who asked for the read.
 */
async function setReportsAside(
  runtime: CommerceRuntime,
  tx: Transaction,
  input: ConfirmReadInput,
  read: ClosedCallRead,
  /** The hold that the read was about, when its request made more than one. */
  of?: PaymentHold,
): Promise<string> {
  const { actor, payment, intent } = input;
  const kept = await runtime.keptHolds.loadFalseChargeRead(tx, read.id);
  const holds = await holdsOf(runtime, tx, payment);
  const hold = of ?? holdOfRequest(holds, intent);
  // one that Fixora never recorded stands in the way for as long as it is on the card
  const stands =
    payment.state !== 'AUTH_FAILED' &&
    read.ofHold === 'HELD' &&
    hold !== undefined &&
    hold.rows.length > 0;
  const reference = hold?.reference ?? null;
  if (
    hold === undefined ||
    reference === null ||
    !(read.finding === 'DECLINED' || stands) ||
    kept?.result !== 'FALSE' ||
    kept.confirmed
  ) {
    throw notApplicable('NOTHING_TO_CONFIRM');
  }
  const { provider } = payment;
  const holdReferences = [reference];
  if (await runtime.providerEvents.isDisputedCharge(tx, { provider, references: holdReferences })) {
    throw notApplicable('CHARGE_REPORTED');
  }
  if (await isOtherHoldSaidCharged(runtime, tx, payment, referencesOf(holds))) {
    throw notApplicable('REPORT_DISAGREES');
  }
  if (kept.readByUserId === actor.userId) throw notApplicable('SECOND_PERSON_NEEDED');
  const intents = await runtime.intents.listIntentsForPayment(tx, payment.id);
  if (
    await runtime.providerEvents.hasReportedCharge(tx, {
      paymentId: payment.id,
      provider,
      operationIds: intents.map((i) => i.operationId),
      holdReferences,
      otherHolds: referencesOf(holds, hold),
      since: read.readOrder,
    })
  ) {
    throw notApplicable('REPORT_DISAGREES');
  }
  await runtime.keptHolds.confirmFalseChargeRead(tx, read.id, {
    userId: actor.userId,
    at: runtime.clock(),
  });
  // something else still says it: a later answer or read of a charge of this hold
  if (await isThisHoldSaidCharged(runtime, tx, payment, hold, holds)) {
    throw notApplicable('REPORT_DISAGREES');
  }
  return kept.readByUserId;
}

/**
 * CONFIRM by another person that the hold of an ended payment is gone although it was reported as charged
 * (FIX-COM-005 box 4): every report from before the read no longer counts, so a card may be entered again.
 * Nothing about the payment moves, and it stays ended. While the job goes on and the read shows the hold gone,
 * the payment ends, as for every hold that is gone; while the hold stands, a charge that was asked for is still
 * owed, and an item goes on saying so. For the kept hold of an ended job the same, also when the
 * read shows it still on the card: staff then decide about it as usual. Never when a charge of the hold was disputed, and never
 * when it was reported again since the read began. The case of a kept hold stays open: that is another decision.
 * For a hold that Fixora asked to free, that it is gone is what was asked for: the release is recorded as done.
 * One of several holds of a payment is settled by itself: the items stay while something still says that another
 * one was charged, and when the hold that a new one took the place of is still on the card, an item says that it
 * must be freed (ADR-0023 RH-13).
 */
async function confirmFalseCharge(
  runtime: CommerceRuntime,
  tx: Transaction,
  input: ConfirmReadInput,
  read: ClosedCallRead,
): Promise<CommandResult<PaymentCommandData>> {
  const { actor, payment, intent } = input;
  const readByUserId = await setReportsAside(runtime, tx, input, read);
  if (intent.providerOperation === 'releaseAuthorization') {
    if (await releaseReportedSince(runtime, tx, input, read, 'DECLINED')) {
      throw notApplicable('REPORT_DISAGREES');
    }
    const standing = await readReleaseStanding(runtime, tx, payment);
    if (!standing.chargeRuledOut) throw notApplicable('CHARGE_REPORTED');
    await closeAsApplied(runtime, tx, intent);
    return endPayment(
      runtime,
      tx,
      input,
      read,
      endRefusedRelease(payment, { standing }),
      readByUserId,
    );
  }
  const open = (await listMoneyItems(runtime, tx, payment.id)).filter(
    (item) => item.status === 'OPEN',
  );
  const decidedByStaff = open.some((item) => item.kind === KEPT_HOLD_ITEM);
  const { jobEnd } = input;
  const goesOn = jobEnd === 'RUNNING' || jobEnd === 'COMPLETED_FIRST';
  const all = await runtime.intents.listIntentsForPayment(tx, payment.id);
  const hold = holdOfRequest(await holdsOf(runtime, tx, payment), intent);
  const requests = hold?.requests ?? [intent];
  // a charge, a raise or a new hold that is still on its way settles first, as for the read itself
  const moves = ({ providerOperation }: ProviderCallIntent): boolean =>
    providerOperation === 'capture' ||
    providerOperation === 'adjustAuthorization' ||
    providerOperation === 'replaceAuthorization';
  if (all.some((request) => moves(request) && request.resolution === null)) {
    throw notApplicable('OPEN');
  }
  // one that a new hold took the place of ends nothing: the payment stands on the new one (ADR-0023 RH-14)
  const latest = hold?.rows.at(-1);
  const authorizations = await runtime.payments.listAuthorizations(tx, payment.id);
  const counts = latest !== undefined && !isHoldReplaced(authorizations, latest.id, null);
  const waits = payment.state === 'AUTHORIZED' || payment.state === 'CAPTURE_PENDING';
  if (waits && counts && read.finding === 'DECLINED' && goesOn && !decidedByStaff) {
    // nothing can be charged on that hold any more, so the homeowner enters a card again (a new payment)
    const captures = await runtime.payments.listCaptures(tx, payment.id);
    const ended = endUnchargedPayment(payment, { basis: 'HOLD_GONE', captures });
    const result = await endPayment(runtime, tx, input, read, ended, readByUserId);
    await keepItemOfNextHold(
      runtime,
      tx,
      await loadPayment(runtime, tx, payment.id),
      personActor(actor),
    );
    return result;
  }
  // the charge that was asked for is still owed, and nothing else would show it (G-COM-005-24)
  const owed =
    payment.state === 'CAPTURE_PENDING' && !decidedByStaff
      ? await itemsOfOwedCharge(runtime, tx, all.filter(isCaptureAttempt), open, actor)
      : [];
  // that this hold was not charged says nothing about another request that the number of a charge had carried
  const toldOfOther = await stillTellsOfOtherRequest(runtime, tx, payment);
  const items = (await itemsOfDoubt(runtime, tx, payment, requests)).filter(
    (item) => !owed.includes(item.id) && !toldOfOther.has(item.id),
  );
  for (const { id } of items) await closeItem(runtime, tx, id, actor.userId);
  const release = requests.find((r) => isReplacedHoldRelease(r) && r.resolution !== 'APPLIED');
  if (release !== undefined && read.ofHold === 'HELD') {
    await openUnlinkedItem(runtime, tx, release, 'PROVIDER_NOT_APPLIED', {
      actor: personActor(actor),
    });
  }
  await keepItemOfNextHold(runtime, tx, payment, personActor(actor));
  await auditPayment(runtime, tx, {
    actor,
    action: 'payment.reconcile.false-charge',
    before: payment,
    after: payment,
    reason: input.reason,
    extra: {
      operation_id: intent.operationId,
      closed_reconciliation_item_ids: items.map((item) => item.id).join(','),
      read_by_user_id: readByUserId,
      confirmed_by_user_id: actor.userId,
      provider_read: read.finding,
      provider_showed: read.ofHold,
      provider_read_id: read.id,
      provider_read_at: read.readAt.toISOString(),
      result: 'APPLIED',
    },
  });
  const facts = await readPaymentFacts(runtime, tx, payment.id);
  return Object.freeze({
    outcome: 'changed' as const,
    aggregateId: payment.id,
    data: Object.freeze({ payment: toPaymentDto(facts), result: 'APPLIED' as const }),
  });
}

/** Whether anything still says that this one hold of the payment was charged. */
async function isThisHoldSaidCharged(
  runtime: CommerceRuntime,
  tx: Transaction,
  payment: Payment,
  hold: PaymentHold,
  holds: readonly PaymentHold[],
): Promise<boolean> {
  const intents = await runtime.intents.listIntentsForPayment(tx, payment.id);
  const attempts = intents.filter(isCaptureAttempt);
  const items = await runtime.reconciliation.listReconciliationItemsForPayment(tx, payment.id);
  const about = await itemsAbout(runtime, tx, attempts, items);
  return isHoldEverSaidCharged(runtime, tx, payment, hold, holds, {
    attempts,
    conflicts: await conflictsAbout(runtime, tx, attempts, about),
    namedOnly: PAYMENT_STATES_CHARGED.includes(payment.state),
  });
}

/**
 * The open items that end with a doubt about one hold: every one of the payment but that of a kept hold, or,
 * while the payment has other business (another hold is said to be charged, one is being freed, or the payment
 * was charged), only those about this hold's own requests.
 */
async function itemsOfDoubt(
  runtime: CommerceRuntime,
  tx: Transaction,
  payment: Payment,
  requests: readonly ProviderCallIntent[],
): Promise<readonly ReconciliationItem[]> {
  const own =
    payment.state === 'VOID_PENDING' ||
    PAYMENT_STATES_CHARGED.includes(payment.state) ||
    (await isEverSaidCharged(runtime, tx, payment));
  const all = await listMoneyItems(runtime, tx, payment.id);
  return (own ? await itemsAbout(runtime, tx, requests, all) : all).filter(
    (item) => item.status === 'OPEN' && item.kind !== KEPT_HOLD_ITEM,
  );
}

/**
 * The open items that say of a charge only that it took nothing; when there is none, a new one for the last
 * request. Until the charge is tried again, or its hold ran out, one of them stays (`closingOfChargeItem`).
 */
async function itemsOfOwedCharge(
  runtime: CommerceRuntime,
  tx: Transaction,
  attempts: readonly ProviderCallIntent[],
  open: readonly ReconciliationItem[],
  actor: UserActor,
): Promise<readonly string[]> {
  const last = attempts.at(-1);
  if (last === undefined) throw new Error('confirmFalseCharge: a charge waits without a request');
  const about = await itemsAbout(runtime, tx, attempts, open);
  const kept = about.filter((item) => CHARGE_TOOK_NOTHING.has(item.kind));
  if (kept.length > 0) return kept.map((item) => item.id);
  const sent = (await readPaymentCallStanding(tx, last.operationId)) !== undefined;
  const kind = sent ? 'PROVIDER_NOT_APPLIED' : 'PROVIDER_CALL_NOT_SENT';
  return [await openUnlinkedItem(runtime, tx, last, kind, { actor: personActor(actor) })];
}

/** What an item says about a charge that certainly took nothing. */
const CHARGE_TOOK_NOTHING: ReadonlySet<string> = new Set([
  'PROVIDER_CALL_NOT_SENT',
  'PROVIDER_NOT_APPLIED',
  'PROVIDER_DECLINED',
  'WORK_ORDER_NOT_CHARGEABLE',
]);

/** A read that was kept for two people: the second one sets the reports aside. `null`: one person confirms it. */
async function readForTwo(
  runtime: CommerceRuntime,
  tx: Transaction,
  input: ConfirmReadInput,
  read: ClosedCallRead,
): Promise<string | null> {
  const kept = await runtime.keptHolds.loadFalseChargeRead(tx, read.id);
  return kept === undefined ? null : setReportsAside(runtime, tx, input, read);
}

/** Whether the provider reported this about the release since the read began: the read is then older news. */
async function releaseReportedSince(
  runtime: CommerceRuntime,
  tx: Transaction,
  { payment, intent }: ConfirmReadInput,
  read: ClosedCallRead,
  outcome: 'CONFIRMED' | 'DECLINED',
): Promise<boolean> {
  const reports = await runtime.providerEvents.listRequestReports(tx, {
    provider: payment.provider,
    subject: 'AUTHORIZATION_RELEASE',
    operationIds: [intent.operationId],
    providerReference: null,
  });
  return reports.some(
    (report) => report.outcome === outcome && report.storedOrder >= read.readOrder,
  );
}

/**
 * The open items that end when two people settled the hold of this request: every one of the payment, or all but
 * that of a kept hold, and never one that is only about another hold, such as one that Fixora could not free
 * (ADR-0023 RH-14). When no other is open, one is opened for this confirmation. What is settled already was refused
 * before (`intentOf`). `of`: the hold that was settled, when its request made more than one (RH-16).
 */
async function openItemsOf(
  runtime: CommerceRuntime,
  tx: Transaction,
  { actor, payment, intent }: ConfirmReadInput,
  { butKeptHold = false, of }: { readonly butKeptHold?: boolean; readonly of?: PaymentHold } = {},
): Promise<readonly [string, ...string[]]> {
  const items = await listMoneyItems(runtime, tx, payment.id);
  const open = items.filter(
    (item) => item.status === 'OPEN' && !(butKeptHold && item.kind === KEPT_HOLD_ITEM),
  );
  const holds = await holdsOf(runtime, tx, payment);
  const settledHold = of ?? holdOfRequest(holds, intent);
  const own = await itemsAbout(runtime, tx, settledHold?.requests ?? [intent], open);
  const kept = new Set<string>();
  for (const hold of holds) {
    if (hold.reference === settledHold?.reference) continue;
    for (const item of await openItemsAboutHold(runtime, tx, payment, hold)) {
      if (!own.some(({ id }) => id === item.id)) kept.add(item.id);
    }
  }
  const [first, ...others] = open.map(({ id }) => id).filter((id) => !kept.has(id));
  if (first !== undefined) return [first, ...others];
  return [
    await openUnlinkedItem(runtime, tx, intent, 'CONFIRMATION_REQUIRED', {
      actor: personActor(actor),
    }),
  ];
}

/** Whether a report that came since the read began says something else than the read. */
const contradictsSince = (
  report: RequestReport,
  fact: Pick<PaymentProviderFact, 'providerReference' | 'amount'>,
  readOrder: EventOrder,
): boolean =>
  report.storedOrder >= readOrder &&
  (report.outcome === 'DECLINED' ||
    report.providerReference !== fact.providerReference ||
    (report.outcome === 'CONFIRMED' &&
      (report.amount?.amountMinor !== fact.amount?.amountMinor ||
        report.amount?.currency !== fact.amount?.currency)));

/**
 * What this person may confirm about a refund (`refund-paid.ts`). One person is enough for exactly what was asked.
 * For another amount, or when something from before the read says otherwise, it takes another person than the one
 * who asked, the provider's whole list of refunds, because the other word may be about a second refund, and
 * no report since the read that says something else (G-COM-005-17, G-COM-005-20).
 */
async function refundToConfirm(
  runtime: CommerceRuntime,
  tx: Transaction,
  { actor, payment, intent }: ConfirmReadInput,
  read: ClosedCallRead,
): Promise<{ readonly fact: PaymentProviderFact; readonly readByUserId: string | null }> {
  const refunds = await runtime.payments.listRefunds(tx, payment.id);
  const shown = await refundShownPaid(runtime, tx, { payment, intent, refunds, read });
  if (shown === undefined) throw notApplicable('NOTHING_TO_CONFIRM');
  const { fact, readByUserId } = shown;
  if (!shown.needsTwo) return { fact, readByUserId: null };
  const reports = await runtime.providerEvents.listRequestReports(tx, {
    provider: payment.provider,
    subject: 'REFUND',
    operationIds: [intent.operationId],
    providerReference: fact.providerReference,
  });
  if (reports.some((report) => contradictsSince(report, fact, read.readOrder))) {
    throw notApplicable('REPORT_DISAGREES');
  }
  if (!shown.confirmable || readByUserId === null) throw notApplicable('NOTHING_TO_CONFIRM');
  if (readByUserId === actor.userId) throw notApplicable('SECOND_PERSON_NEEDED');
  return { fact, readByUserId };
}

/**
 * The second person's confirmation of a charge that a read showed: never the one who asked, and not once a
 * report since the read says something else.
 */
async function confirmChargeRead(
  runtime: CommerceRuntime,
  tx: Transaction,
  input: ConfirmReadInput,
  read: ClosedCallRead,
  job?: RecordedChargeJob,
): Promise<{ readonly fact: PaymentProviderFact; readonly readByUserId: string }> {
  const { actor, payment } = input;
  const kept = await runtime.keptHolds.loadFalseChargeRead(tx, read.id);
  const fact = read.holdCharge ?? read.fact;
  if (fact?.outcome !== 'CONFIRMED' || kept?.result !== 'CHARGED' || kept.confirmed) {
    throw notApplicable('NOTHING_TO_CONFIRM');
  }
  const holds = await holdsOf(runtime, tx, payment);
  if (await isOtherHoldSaidCharged(runtime, tx, payment, referencesOf(holds))) {
    throw notApplicable('REPORT_DISAGREES');
  }
  if (kept.readByUserId === actor.userId) throw notApplicable('SECOND_PERSON_NEEDED');
  const { provider } = payment;
  const intents = await runtime.intents.listIntentsForPayment(tx, payment.id);
  const reports = await runtime.providerEvents.listRequestReports(tx, {
    provider,
    subject: 'CAPTURE',
    operationIds: intents.map((i) => i.operationId),
    providerReference: fact.providerReference,
  });
  // a report that names another hold of the payment is about that one
  const others = referencesOf(holds).filter((reference) => reference !== fact.providerReference);
  const saysOtherwise = reports.some(
    (report) =>
      !(report.providerReference !== null && others.includes(report.providerReference)) &&
      contradictsSince(report, fact, read.readOrder),
  );
  const toFree = payment.state === 'VOID_PENDING';
  if (
    saysOtherwise ||
    (toFree && (await releaseReportedSince(runtime, tx, input, read, 'CONFIRMED')))
  ) {
    throw notApplicable('REPORT_DISAGREES');
  }
  await runtime.keptHolds.confirmFalseChargeRead(tx, read.id, {
    userId: actor.userId,
    at: runtime.clock(),
    ...(job === undefined ? {} : { job }),
  });
  return { fact, readByUserId: kept.readByUserId };
}

/**
 * No charge of the payment's other holds may be unclear when a charge of this one is recorded (ADR-0023 RH-14):
 * each one that was sent took nothing for certain, or the newest read of its hold shows that hold gone.
 */
async function requireNoOtherCharge(
  runtime: CommerceRuntime,
  tx: Transaction,
  others: readonly PaymentHold[],
): Promise<void> {
  for (const hold of others) {
    for (const request of hold.requests.filter(isCaptureAttempt)) {
      if (await chargeTookNothing(tx, request)) continue;
      if ((await tookNothing(tx, request)) !== null) continue;
      if ((await latestClosedCallRead(tx, request.operationId))?.finding === 'DECLINED') continue;
      throw notApplicable('OPEN');
    }
  }
}

/**
 * A charge of one hold is recorded, so every other recorded hold of the payment is freed: Fixora never charges
 * two (ADR-0023 RH-12, RH-14). The regular check of the card holds sends each request, once for each hold. One
 * that was asked for before stands as it is.
 */
async function freeOtherHolds(
  runtime: CommerceRuntime,
  tx: Transaction,
  payment: Payment,
  others: readonly PaymentHold[],
): Promise<void> {
  for (const hold of others) {
    const latest = hold.rows.at(-1);
    if (latest === undefined || hold.requests.some(isReplacedHoldRelease)) continue;
    await runtime.intents.recordIntent(tx, {
      operationId: runtime.newId(),
      paymentId: payment.id,
      command: 'ReleaseReplacedHold',
      amount: latest.amount,
      paymentAuthorizationId: latest.id,
      askedByUserId: null,
      askedAt: runtime.clock(),
    });
  }
}

/**
 * CONFIRM by another person that a hold was charged (FIX-COM-005 box 4): a kept hold, as it was reported, or one
 * that Fixora asked to free, when the charge is of another amount or something contradicts it; and every charge
 * of another amount than asked, of a hold that Fixora never recorded, or on a payment that had ended
 * (G-COM-005-16); and one made as asked whose fee fits no try (G-COM-005-21). What the provider shows is recorded, whatever the amount, with no fee and so no payout: what
 * the company is paid for it is a named owner's decision. Nobody is charged again, and what is owed back leaves
 * by a refund as any other. Every other hold of the payment is freed (`freeOtherHolds`). A report since the read that says
 * something else stops it. A dispute does not: it is kept with no payment until its charge is recorded, and
 * the regular check then joins it or gives it to a person.
 */
async function confirmHoldChargedByTwo(
  runtime: CommerceRuntime,
  tx: Transaction,
  input: ConfirmReadInput,
  read: ClosedCallRead,
  /** The hold that the read was about, when its request made more than one. */
  of?: PaymentHold,
): Promise<CommandResult<PaymentCommandData>> {
  const { actor, payment, intent } = input;
  if (PAYMENT_STATES_CHARGED.includes(payment.state)) {
    throw precondition('CAPTURE_ALREADY_RECORDED');
  }
  if (input.jobEnd === null) throw notApplicable('READ_REPLACED');
  // G-COM-005-29: the hold is that of the other request under this number, so nobody knows whose card it was
  if ((await holdInDoubt(runtime, tx, intent)) === 'NUMBER_USED') {
    throw notApplicable('NOT_CONFIRMABLE');
  }
  await itemsNotJudgedBy(runtime, tx, intent, actor);
  const job = await recordedChargeFor(runtime, tx, payment, input.jobEnd);
  const holds = await holdsOf(runtime, tx, payment);
  const charged = of ?? holdOfRequest(holds, intent);
  const others = holds.filter((hold) => hold.reference !== charged?.reference);
  await requireNoOtherCharge(runtime, tx, others);
  const { fact, readByUserId } = await confirmChargeRead(runtime, tx, input, read, job);
  if (intent.resolution === null) {
    // the charge's own answer was lost: the request is closed with a person, never as applied
    await openReconciliation(runtime, tx, intent, 'CONFIRMATION_REQUIRED', {
      resolve: true,
      actor: personActor(actor),
    });
  }
  // a charge whose number had carried another request: the payment's own hold was read, and the record of the
  // number says what that one asked for (G-COM-005-29)
  const otherAsk =
    fact.ask.kind === 'RECORDED' && (await isNumberOfOtherCharge(runtime, tx, intent))
      ? fact.ask.amount
      : undefined;
  const items = await openItemsOf(runtime, tx, input, of === undefined ? {} : { of });
  const confirmed = confirmReportedCharge(payment, {
    authorizations: await runtime.payments.listAuthorizations(tx, payment.id),
    captures: await runtime.payments.listCaptures(tx, payment.id),
    fact: { evidence: fact, source: { kind: 'RECONCILIATION', reconciliationItemId: items[0] } },
    askedUnder: intent.operationId,
    heldAsk: otherAsk ?? intent.amount,
    besideLive: job === 'OTHER_PAYMENT',
    confirmer: { kind: 'PERSON', userId: actor.userId },
    appliedAt: runtime.clock(),
  });
  if (confirmed.outcome === 'ALREADY_APPLIED') throw notApplicable('RESOLVED');
  // a proposal, or a decided charge that took nothing, is over: this is the charge of the hold. That staff
  // decided to free the hold stays on record, as when the exact charge is confirmed, and so does a decided charge
  // that was made as decided: only its fee is not known. One of another amount, or made by the other request that
  // the number had carried, is not what staff decided
  if (payment.state !== 'VOID_PENDING') {
    const isOther =
      read.ofHold === 'CHARGED' || (await isChargeOfOther(runtime, tx, intent, read.fact));
    const carriedOut = isOther ? null : intent.keptHoldDecisionId;
    await endOpenDecision(runtime, tx, payment.id, carriedOut);
  }
  const saved = await runtime.payments.savePayment(tx, confirmed.change);
  const { capture } = await runtime.payments.recordCapture(
    tx,
    payment.id,
    saved.version,
    confirmed.capture,
  );
  await handOver(runtime, tx, intent.command, confirmed.transitions, personActor(actor), [
    { kind: 'CAPTURE_CONFIRMED', paymentId: payment.id, paymentCaptureId: capture.id },
  ]);
  await freeOtherHolds(runtime, tx, payment, others);
  const result = await settled(runtime, tx, input, read, items, {
    read_by_user_id: readByUserId,
    provider_showed: 'CHARGED',
    charge_is_for: job,
  });
  const after = await loadPayment(runtime, tx, payment.id);
  await keepItemOfNextHold(runtime, tx, after, personActor(actor));
  if (of !== undefined) await keepItemOfSeveral(runtime, tx, after, intent, actor);
  return result;
}

/**
 * One of several holds of a request was settled, and another one is not: a person keeps an open item about the
 * request until it is (ADR-0023 RH-16). Answers whether one is left.
 */
async function keepItemOfSeveral(
  runtime: CommerceRuntime,
  tx: Transaction,
  payment: Payment,
  intent: ProviderCallIntent,
  actor: UserActor,
): Promise<boolean> {
  if ((await unsettledHoldsOf(runtime, tx, payment, intent)).length === 0) return false;
  const about = await itemsAboutRequest(runtime, tx, intent);
  if (!about.some((item) => item.status === 'OPEN')) {
    await openUnlinkedItem(runtime, tx, intent, 'PROVIDER_ANSWER_CONFLICT', {
      actor: personActor(actor),
    });
  }
  return true;
}

/**
 * CONFIRM by another person of what a read showed about one of several holds of one request (ADR-0023 RH-16). The
 * read counts only while it is newer than every report about any of these holds. A charge is recorded as every
 * other that two people found. A hold that is gone settles only itself; once every one is settled the request ends:
 * the payment of a first hold ends and a card may be entered again, and a payment with an earlier hold goes on with
 * that one. When a hold of a first request was told of without its name, the homeowner's whole list comes next.
 */
async function confirmOneOfSeveral(
  runtime: CommerceRuntime,
  tx: Transaction,
  input: ConfirmReadInput,
  read: ClosedCallRead,
  several: readonly PaymentHold[],
): Promise<CommandResult<PaymentCommandData>> {
  const { actor, payment, intent } = input;
  const about = await readOfHold(tx, intent, read.id);
  const hold = several.find((one) => one.reference === about?.reference);
  if (about === undefined || hold === undefined) throw notApplicable('NOTHING_TO_CONFIRM');
  const captures = await runtime.payments.listCaptures(tx, payment.id);
  const recorded = captures.map((charge) => charge.providerReference);
  const since = about.readOrder;
  if (await isAnyReportedSince(runtime, tx, payment, intent, several, since, recorded)) {
    throw notApplicable('REPORT_DISAGREES');
  }
  if (about.charged) return confirmHoldChargedByTwo(runtime, tx, input, read, hold);
  const readBy = await setReportsAside(runtime, tx, input, read, hold);
  if (intent.resolution === null) {
    // the call's own answer was lost: the request is closed with a person, never as applied
    await openReconciliation(runtime, tx, intent, 'CONFIRMATION_REQUIRED', {
      resolve: true,
      actor: personActor(actor),
    });
  }
  const extra = { read_by_user_id: readBy, provider_showed: 'GONE' };
  if (await keepItemOfSeveral(runtime, tx, payment, intent, actor)) {
    return settled(runtime, tx, input, read, [], extra);
  }
  if (payment.state === 'AUTHORIZATION_PENDING') {
    if (
      (await isHoldUnnamed(runtime, tx, payment, intent)) ||
      (await isStrayHoldReported(runtime, tx, payment, intent))
    ) {
      return settled(runtime, tx, input, read, [], extra);
    }
    const ended = endUntakenAuthorization(payment, { basis: 'WRONG_HOLD_GONE' });
    return endPayment(runtime, tx, input, read, ended, readBy, hold);
  }
  const items =
    payment.state === 'AUTH_FAILED'
      ? await itemsOfDoubt(runtime, tx, payment, hold.requests)
      : (await itemsAboutRequest(runtime, tx, intent)).filter((item) => item.status === 'OPEN');
  const ids = items.map((item) => item.id);
  const result = await settled(runtime, tx, input, read, ids, extra);
  await keepItemOfNextHold(runtime, tx, payment, personActor(actor));
  return result;
}

/**
 * CONFIRM that the hold of an ended job was charged although Fixora asked to free it (FIX-COM-005 box 4): the
 * read this person saw shows exactly the held amount as charged under the hold's own reference. The charge is
 * recorded, with no fee, because nobody knows which one was taken; then it can be refunded as any other.
 * A report or an answer of another amount or another reference stops it.
 */
async function confirmHoldCharged(
  runtime: CommerceRuntime,
  tx: Transaction,
  input: ConfirmReadInput,
  read: ClosedCallRead,
): Promise<CommandResult<PaymentCommandData>> {
  const { actor, payment, intent } = input;
  const { fact } = read;
  if (fact?.outcome !== 'CONFIRMED') throw notApplicable('NOTHING_TO_CONFIRM');
  // the provider also said that it freed the hold
  if ((await listOwnAnswers(tx, intent.operationId)).some((own) => own.state === 'SUCCEEDED')) {
    throw notApplicable('REPORT_DISAGREES');
  }
  const { provider } = payment;
  if (
    await reportDisagreesWithRead(runtime, tx, {
      provider,
      intent,
      fact,
      readOrder: read.readOrder,
    })
  ) {
    throw notApplicable('REPORT_DISAGREES');
  }
  const [itemId, ...others] = await itemsToSettle(runtime, tx, intent, actor);
  const confirmed = confirmReportedCharge(payment, {
    authorizations: await runtime.payments.listAuthorizations(tx, payment.id),
    captures: await runtime.payments.listCaptures(tx, payment.id),
    fact: {
      evidence: fact,
      source: { kind: 'RECONCILIATION', reconciliationItemId: itemId },
    },
    askedUnder: intent.operationId,
    confirmer: { kind: 'PERSON', userId: actor.userId },
    appliedAt: runtime.clock(),
  });
  if (confirmed.outcome === 'ALREADY_APPLIED') throw notApplicable('RESOLVED');
  const saved = await runtime.payments.savePayment(tx, confirmed.change);
  const { capture } = await runtime.payments.recordCapture(
    tx,
    payment.id,
    saved.version,
    confirmed.capture,
  );
  await handOver(runtime, tx, intent.command, confirmed.transitions, personActor(actor), [
    { kind: 'CAPTURE_CONFIRMED', paymentId: payment.id, paymentCaptureId: capture.id },
  ]);
  return settled(runtime, tx, input, read, [itemId, ...others]);
}

/**
 * CONFIRM that the hold of an ended job is gone although the provider refused to free it (G-COM-004-1): the
 * read this person saw showed it, so the release is recorded as done. Whenever anything said that the hold
 * was charged, also the answer to the release itself, one person moves nothing: the read is then kept with who
 * asked for it, and another person confirms it, as every read that needs two (`readNeedsTwo`).
 */
async function confirmReleaseEnded(
  runtime: CommerceRuntime,
  tx: Transaction,
  input: ConfirmReadInput,
  read: ClosedCallRead,
): Promise<CommandResult<PaymentCommandData>> {
  const { payment, intent } = input;
  if (isReplacedHoldRelease(intent)) return confirmReplacedHoldFreed(runtime, tx, input, read);
  const byTwo = await runtime.keptHolds.loadFalseChargeRead(tx, read.id);
  if (byTwo !== undefined) {
    return byTwo.result === 'CHARGED'
      ? confirmHoldChargedByTwo(runtime, tx, input, read)
      : confirmFalseCharge(runtime, tx, input, read);
  }
  if (read.finding === 'SUCCEEDED') return confirmHoldCharged(runtime, tx, input, read);
  if (read.finding !== 'DECLINED') throw notApplicable('NOTHING_TO_CONFIRM');
  if (await releaseSaidCharged(runtime, tx, payment, intent)) {
    throw notApplicable('CHARGE_REPORTED');
  }
  const standing = await readReleaseStanding(runtime, tx, payment);
  if (!standing.chargeRuledOut) throw notApplicable('CHARGE_REPORTED');
  // an open request was answered with "pending" (G-COM-005-44): a report since that it was refused is newer
  if (
    intent.resolution === null &&
    (await releaseReportedSince(runtime, tx, input, read, 'DECLINED'))
  ) {
    throw notApplicable('REPORT_DISAGREES');
  }
  await closeAsApplied(runtime, tx, intent);
  return endPayment(runtime, tx, input, read, endRefusedRelease(payment, { standing }));
}

/** The payment ends by what a person confirmed: its open items are closed, and the read is audited. */
async function endPayment(
  runtime: CommerceRuntime,
  tx: Transaction,
  input: ConfirmReadInput,
  read: ClosedCallRead,
  ended: PaymentResult,
  /** Who asked for the read, when a second person confirms it: it then settles every open item about the money. */
  readByUserId: string | null = null,
  /** The hold that was settled last, when its request made more than one. */
  of?: PaymentHold,
): Promise<CommandResult<PaymentCommandData>> {
  const { actor, intent, payment } = input;
  const items =
    readByUserId === null
      ? await itemsToSettle(runtime, tx, intent, actor)
      : // a payment that ends without a charge does not decide what is owed for work that was started
        await openItemsOf(runtime, tx, input, {
          butKeptHold: payment.state === 'CAPTURE_PENDING',
          ...(of === undefined ? {} : { of }),
        });
  await runtime.payments.savePayment(tx, ended.change);
  await handOver(runtime, tx, intent.command, ended.transitions, personActor(actor));
  return settled(
    runtime,
    tx,
    input,
    read,
    items,
    readByUserId === null ? {} : { read_by_user_id: readByUserId },
  );
}

/** What a confirmed read settled: its open items are closed, and the read is audited. */
async function settled(
  runtime: CommerceRuntime,
  tx: Transaction,
  { actor, payment, intent, reason }: ConfirmReadInput,
  read: ClosedCallRead,
  items: readonly string[],
  extra: Readonly<Record<string, string | null>> = {},
): Promise<CommandResult<PaymentCommandData>> {
  const toldOfOther = await stillTellsOfOtherRequest(runtime, tx, payment);
  const closed = items.filter((id) => !toldOfOther.has(id));
  for (const id of closed) await closeItem(runtime, tx, id, actor.userId);
  await auditPayment(runtime, tx, {
    actor,
    action: 'payment.reconcile.confirm',
    before: payment,
    after: await loadPayment(runtime, tx, payment.id),
    reason,
    extra: {
      ...extra,
      operation_id: intent.operationId,
      reconciliation_item_id: items[0] ?? null,
      closed_reconciliation_item_ids: closed.join(','),
      confirmed_by_user_id: actor.userId,
      provider_read: read.finding,
      provider_read_id: read.id,
      provider_read_at: read.readAt.toISOString(),
      ...(read.holdShown === null ? {} : { hold_shown: read.holdShown }),
      result: 'APPLIED',
    },
  });
  const facts = await readPaymentFacts(runtime, tx, payment.id);
  return Object.freeze({
    outcome: 'changed' as const,
    aggregateId: payment.id,
    data: Object.freeze({ payment: toPaymentDto(facts), result: 'APPLIED' as const }),
  });
}

/**
 * CONFIRM that a refund that is recorded as paid failed at the provider afterwards (G-COM-005-37): the read a
 * colleague asked for shows exactly that refund as failed. The record is taken back: the refund is asked for and
 * not paid, the payment stands where its other refunds leave it, and an item says that the money is still owed.
 * No money moves. Never the person who asked for the read; not once a report since says that it was paid.
 */
async function confirmRefundFailed(
  runtime: CommerceRuntime,
  tx: Transaction,
  input: ConfirmReadInput,
  read: ClosedCallRead,
  refunds: readonly Refund[],
  refund: Refund,
): Promise<CommandResult<PaymentCommandData>> {
  const { actor, payment, intent } = input;
  const { providerReference } = refund;
  if (!showsRecordedFailed(read, refund) || providerReference === null) {
    throw notApplicable('NOTHING_TO_CONFIRM');
  }
  const reports = await runtime.providerEvents.listRequestReports(tx, {
    provider: payment.provider,
    subject: 'REFUND',
    operationIds: [intent.operationId],
    providerReference,
  });
  if (reports.some((r) => r.outcome !== 'DECLINED' && r.storedOrder >= read.readOrder)) {
    throw notApplicable('REPORT_DISAGREES');
  }
  const check = await runtime.providerEvents.loadRefundCheckOfRead(tx, read.id);
  if (check === undefined) throw notApplicable('NOTHING_TO_CONFIRM');
  const { readByUserId } = check;
  if (readByUserId === actor.userId) throw notApplicable('SECOND_PERSON_NEEDED');
  const back = takeBackRefund(payment, {
    refunds,
    refundId: refund.id,
    readByUserId,
    confirmedByUserId: actor.userId,
  });
  const saved = await runtime.payments.savePayment(tx, back.change);
  await runtime.payments.takeBackRefund(tx, payment.id, saved.version, {
    refundId: refund.id,
    operationId: intent.operationId,
    providerReadId: read.id,
    readByUserId,
    confirmedByUserId: actor.userId,
    completedAt: back.completedAt,
    takenBackAt: runtime.clock(),
    readAt: read.readAt,
    readOrder: read.readOrder,
  });
  await handOver(runtime, tx, intent.command, back.transitions, personActor(actor));
  // what else was reported under this request, or shown in the provider's list, is not settled by this
  const others = await runtime.providerEvents.itemsAboutOtherRefunds(tx, {
    operationId: intent.operationId,
    providerReference,
  });
  const answeredOther = (await listOwnAnswers(tx, intent.operationId)).some(
    (answer) =>
      answer.state !== 'DECLINED' &&
      answer.providerReference !== null &&
      answer.providerReference !== providerReference,
  );
  const open =
    answeredOther || (await isRefundListInDoubt(runtime, tx, payment))
      ? []
      : (await itemsAboutRequest(runtime, tx, intent)).filter(
          (i) => i.status === 'OPEN' && !others.has(i.id),
        );
  for (const item of open) await closeItem(runtime, tx, item.id, actor.userId);
  // it is still owed, and nothing else would show it
  const owed = await openUnlinkedItem(runtime, tx, intent, 'PROVIDER_NOT_APPLIED', {
    actor: personActor(actor),
  });
  // and what it had given back of others
  await openOwedItems(runtime, tx, payment.id, personActor(actor));
  await auditPayment(runtime, tx, {
    actor,
    action: 'payment.refund.take-back',
    before: payment,
    after: await loadPayment(runtime, tx, payment.id),
    reason: input.reason,
    extra: {
      operation_id: intent.operationId,
      refund_id: refund.id,
      recorded_as_paid_at: back.completedAt.toISOString(),
      provider_read: read.finding,
      provider_read_id: read.id,
      provider_read_at: read.readAt.toISOString(),
      read_by_user_id: readByUserId,
      confirmed_by_user_id: actor.userId,
      closed_reconciliation_item_ids: open.map((i) => i.id).join(','),
      reconciliation_item_id: owed,
    },
  });
  const facts = await readPaymentFacts(runtime, tx, payment.id);
  return Object.freeze({
    outcome: 'changed' as const,
    aggregateId: payment.id,
    data: Object.freeze({ payment: toPaymentDto(facts), result: 'APPLIED' as const }),
  });
}

/**
 * CONFIRM of a refund that the provider answered with "pending" and whose own record now shows it as failed
 * (G-COM-002-16). The request is closed as one the provider declined, as after a report that says so: the money
 * is still owed, and an item stays open that says that.
 */
async function confirmPendingFailed(
  runtime: CommerceRuntime,
  tx: Transaction,
  input: ConfirmReadInput,
  read: ClosedCallRead,
): Promise<CommandResult<PaymentCommandData>> {
  const { actor, payment, intent } = input;
  const { operationId } = intent;
  const { fact } = read;
  if (fact === null) throw notApplicable('NOTHING_TO_CONFIRM');
  // somebody said since, or before under another name, that the money moved
  if (await wasRefundSaidPaid(runtime, tx, operationId)) throw notApplicable('REPORT_DISAGREES');
  const about = (await itemsAboutRequest(runtime, tx, intent)).filter((i) => i.status === 'OPEN');
  const told = await openReconciliation(runtime, tx, intent, 'PROVIDER_DECLINED', {
    resolve: true,
    fact,
    actor: personActor(actor),
  });
  const kept = told.kind === 'RECONCILIATION' ? told.reconciliationItemId : null;
  const aboutOthers =
    fact.providerReference === null
      ? new Set<string>()
      : await runtime.providerEvents.itemsAboutOtherRefunds(tx, {
          operationId,
          providerReference: fact.providerReference,
        });
  const closed = about.map((i) => i.id).filter((id) => id !== kept && !aboutOthers.has(id));
  for (const id of closed) await closeItem(runtime, tx, id, actor.userId);
  // nor one about the other refunds of the payment
  if (await isRefundListInDoubt(runtime, tx, payment)) {
    await openUnlinkedItem(runtime, tx, intent, 'PROVIDER_ANSWER_CONFLICT', {
      actor: personActor(actor),
    });
  }
  const after = await loadPayment(runtime, tx, payment.id);
  await auditPayment(runtime, tx, {
    actor,
    action: 'payment.reconcile.confirm',
    before: payment,
    after,
    reason: input.reason,
    extra: {
      operation_id: operationId,
      refund_id: intent.refundId,
      reconciliation_item_id: kept,
      closed_reconciliation_item_ids: closed.join(','),
      confirmed_by_user_id: actor.userId,
      provider_read: read.finding,
      provider_read_id: read.id,
      provider_read_at: read.readAt.toISOString(),
      result: 'APPLIED',
    },
  });
  const facts = await readPaymentFacts(runtime, tx, payment.id);
  return Object.freeze({
    outcome: 'changed' as const,
    aggregateId: payment.id,
    data: Object.freeze({ payment: toPaymentDto(facts), result: 'APPLIED' as const }),
  });
}

/**
 * CONFIRM of a refund or charge whose request ended without a result (G-COM-005-13, G-COM-005-12): what
 * the latest read found, applied by this person under the request's and the payment's locks. A closed
 * request keeps the resolution it was closed with; the refund or charge itself is recorded. A rule
 * refusal is this person's answer and moves nothing.
 */
async function confirmRead(
  runtime: CommerceRuntime,
  tx: Transaction,
  input: ConfirmReadInput,
): Promise<CommandResult<PaymentCommandData>> {
  const { actor, payment, intent } = input;
  const operationId = intent.operationId;
  const read = await latestClosedCallRead(tx, operationId);
  if (read === undefined) throw notApplicable('NOTHING_TO_CONFIRM');
  // the person confirms the read they saw, never one made since, whatever that one found
  if (input.providerReadId === null) throw requestInvalid(['provider_read_id']);
  if (input.providerReadId !== read.id) throw notApplicable('READ_REPLACED');
  if (intent.providerOperation !== 'refund') {
    // every request about the hold is answered by the same record of the provider: only the newest one counts
    const hold = holdOfRequest(await holdsOf(runtime, tx, payment), intent);
    const aboutHold = (hold?.requests ?? [intent]).map((i) => i.operationId);
    if (await isClosedCallReadReplaced(tx, read.id, aboutHold)) {
      throw notApplicable('READ_REPLACED');
    }
  }
  const several = await severalHoldsOf(runtime, tx, payment, intent);
  if (several.length > 0) return confirmOneOfSeveral(runtime, tx, input, read, several);
  if (makesHold(intent)) {
    if (read.holdShown === 'MADE') {
      // the request still waits for this hold: a report or an answer since would have settled it
      if ((await pendingHoldReference(runtime, tx, intent)) === undefined) {
        throw notApplicable('NOTHING_TO_CONFIRM');
      }
      return confirmHoldMade(runtime, tx, input, read);
    }
    const ended = payment.state === 'AUTH_FAILED';
    const wrong = await waitsForWrongHold(runtime, tx, payment, intent);
    const kept = !wrong && (await holdToCheckOf(runtime, tx, payment, intent)) !== undefined;
    if (read.ofHold === 'CHARGED' && (kept || wrong || ended)) {
      return confirmHoldChargedByTwo(runtime, tx, input, read);
    }
    if (kept || ended) {
      return confirmFalseCharge(runtime, tx, input, read);
    }
    return confirmHoldGone(runtime, tx, input, read);
  }
  if (intent.providerOperation === 'releaseAuthorization') {
    return confirmReleaseEnded(runtime, tx, input, read);
  }
  const byTwo = isCaptureAttempt(intent)
    ? await runtime.keptHolds.loadFalseChargeRead(tx, read.id)
    : undefined;
  const otherCharge = await isChargeOfOther(runtime, tx, intent, read.fact);
  if (otherCharge && byTwo === undefined) throw notApplicable('REPORT_DISAGREES');
  if (byTwo !== undefined && (read.ofHold === 'CHARGED' || otherCharge)) {
    return confirmHoldChargedByTwo(runtime, tx, input, read);
  }
  if (intent.providerOperation === 'refund') {
    const refunds = await runtime.payments.listRefunds(tx, payment.id);
    const recorded = refunds.find((r) => r.id === intent.refundId);
    if (recorded?.status === 'COMPLETED') {
      return confirmRefundFailed(runtime, tx, input, read, refunds, recorded);
    }
    if (intent.resolution === null && read.finding === 'DECLINED') {
      return confirmPendingFailed(runtime, tx, input, read);
    }
  }
  const ofRefund =
    intent.providerOperation === 'refund'
      ? await refundToConfirm(runtime, tx, input, read)
      : undefined;
  const fact = ofRefund?.fact ?? read.fact;
  // a refund that was not paid was recorded so already; a hold that is gone ends its payment
  if (read.finding === 'DECLINED' && intent.providerOperation === 'capture') {
    return confirmHoldEnded(runtime, tx, input, read);
  }
  if (fact?.outcome !== 'CONFIRMED') throw notApplicable('NOTHING_TO_CONFIRM');
  // nobody can say which fee the provider took, so nobody records a split. Two people record the charge itself
  const feePolicy = await chargedFeeRule(runtime, tx, intent, read.platformFee);
  if (feePolicy === undefined) {
    if (byTwo === undefined) throw notApplicable('FEES_DIFFER');
    return confirmHoldChargedByTwo(runtime, tx, input, read);
  }
  let readBy: string | null = null;
  if (byTwo !== undefined) {
    // exactly what was asked, and something from before the read says otherwise: two people settle that
    readBy = (await confirmChargeRead(runtime, tx, input, read)).readByUserId;
  } else if (ofRefund !== undefined) {
    readBy = ofRefund.readByUserId;
  } else if (
    await reportDisagreesWithRead(runtime, tx, {
      provider: payment.provider,
      intent,
      fact,
      readOrder: read.readOrder,
    })
  ) {
    throw notApplicable('REPORT_DISAGREES');
  }
  const [itemId, ...others] = await itemsToSettle(runtime, tx, intent, actor);
  const open = [itemId, ...others];
  const applied = await applyFact(runtime, tx, { ...intent, feePolicy }, fact, {
    source: { kind: 'RECONCILIATION', reconciliationItemId: itemId },
    confirmer: { kind: 'PERSON', userId: actor.userId },
    ...(ofRefund === undefined || readBy === null
      ? {}
      : { refundRead: { id: read.id, readByUserId: readBy } }),
  });
  if (applied === 'ALREADY_APPLIED' || applied === 'DIFFERS') throw notApplicable('RESOLVED');
  if (intent.providerOperation === 'capture') {
    // this is the charge of the hold: a newer proposal, written while it was said to have taken nothing, is over
    await endOpenDecision(runtime, tx, payment.id, intent.keptHoldDecisionId);
  }
  if (intent.resolution === null) {
    await runtime.intents.resolveIntent(tx, operationId, {
      resolution: 'APPLIED',
      resolvedAt: runtime.clock(),
    });
  }
  await handOver(
    runtime,
    tx,
    intent.command,
    applied.transitions,
    personActor(actor),
    applied.facts,
  );
  // what the provider shows answers every open question about this refund, or about this charge, but not one
  // about another refund at the provider that names the same request
  const aboutOthers =
    intent.providerOperation === 'refund' && fact.providerReference !== null
      ? await runtime.providerEvents.itemsAboutOtherRefunds(tx, {
          operationId,
          providerReference: fact.providerReference,
        })
      : new Set<string>();
  const settledItems = open.filter((id) => !aboutOthers.has(id));
  for (const id of settledItems) await closeItem(runtime, tx, id, actor.userId);
  // nor one about the other refunds of the payment
  if (intent.providerOperation === 'refund' && (await isRefundListInDoubt(runtime, tx, payment))) {
    await openUnlinkedItem(runtime, tx, intent, 'PROVIDER_ANSWER_CONFLICT', {
      actor: personActor(actor),
    });
  }
  // paid after all: another one that was closed because this one had its place may be owed (G-COM-005-50)
  if (intent.providerOperation === 'refund') {
    await openOwedItems(runtime, tx, payment.id, personActor(actor));
  }
  const after = await runtime.payments.loadPayment(tx, payment.id);
  if (after === undefined) throw new Error('ReconcilePayment: the payment vanished');
  // this charge is recorded, and another hold may still be said to be charged: the item closed above told of it too
  if (intent.providerOperation === 'capture')
    await keepItemOfNextHold(runtime, tx, after, personActor(actor));
  await auditPayment(runtime, tx, {
    actor,
    action: 'payment.reconcile.confirm',
    before: payment,
    after,
    reason: input.reason,
    extra: {
      operation_id: operationId,
      refund_id: intent.refundId,
      reconciliation_item_id: itemId,
      closed_reconciliation_item_ids: settledItems.join(','),
      ...(readBy === null ? {} : { read_by_user_id: readBy }),
      confirmed_by_user_id: actor.userId,
      provider_read: read.finding,
      provider_read_id: read.id,
      provider_read_at: read.readAt.toISOString(),
      result: 'APPLIED',
    },
  });
  const facts = await readPaymentFacts(runtime, tx, payment.id);
  return Object.freeze({
    outcome: 'changed' as const,
    aggregateId: payment.id,
    data: Object.freeze({ payment: toPaymentDto(facts), result: 'APPLIED' as const }),
  });
}

/**
 * FIX-COM-002 Part 2 (P2-D2): the source of a fact to confirm. A provider read: `null` (the item is
 * the source). A verified webhook: Commerce's own `provider_events` row of that event, which the
 * recorder wrote in the receipt's transaction (FIX-COM-004 Part 2); without it nothing is confirmed.
 */
async function recordedEventOf(
  runtime: CommerceRuntime,
  tx: Transaction,
  fact: PaymentProviderFact,
  paymentId: string,
): Promise<{ readonly id: string; readonly providerEventId: string } | null> {
  const origin = fact.origin;
  if (origin.kind === 'PROVIDER_READ') return null;
  if (origin.kind !== 'PROVIDER_EVENT' || !origin.source.startsWith('payments.')) {
    throw notApplicable('NOT_CONFIRMABLE');
  }
  const provider = origin.source.slice('payments.'.length);
  const event = await runtime.providerEvents.loadProviderEvent(tx, provider, origin.eventId);
  // review MINOR-3 (defence in depth; the rules bind the fact to its ask): the event Commerce
  // recorded for this payment
  if (event?.paymentId !== paymentId) throw notApplicable('EVENT_NOT_RECORDED');
  return Object.freeze({ id: event.id, providerEventId: event.providerEventId });
}

/**
 * `SEND_AGAIN` (FIX-COM-005 box 2; G-COM-002-16, G-COM-002-29): only a request that is still open and that the
 * provider did not take, or was never asked for. Never a first hold, or one on another card: Fixora keeps no card details. A refund
 * also never while a dispute of the payment waits for a person, and never by the person who dealt with one: a
 * real dispute gives the same money back at the bank, so two people must have looked. The claim asks
 * everything again before it sends.
 */
async function requireRequestToSend(
  runtime: CommerceRuntime,
  tx: Transaction,
  payment: Payment,
  intent: ProviderCallIntent,
  userId: string,
): Promise<void> {
  const call = await readPaymentCallStanding(tx, intent.operationId);
  if (
    intent.providerOperation === 'authorize' ||
    intent.enteredAnew ||
    intent.resolution !== null ||
    (call !== undefined && call.ownAnswer !== 'NOT_APPLIED')
  ) {
    throw notApplicable('NOTHING_TO_SEND');
  }
  if (intent.providerOperation !== 'refund') return;
  // a recorded charge whose disputes have ended is still owed as far as the bank did not give it back
  const disputed =
    payment.state === 'DISPUTED' && (await returnedOf(runtime, tx, payment)).returned === undefined;
  if (disputed || (await isDisputeOnlyReported(runtime, tx, payment))) {
    throw precondition('DISPUTE_REPORTED');
  }
  if (await runtime.reconciliation.closedDisputeItem(tx, payment.id, userId)) {
    throw precondition('SECOND_PERSON_NEEDED');
  }
  // the claim would send nothing for any of these reasons, and nobody would be told why
  await requireNoOutsideRecord(runtime, tx, payment);
  const { operationId } = intent;
  await requireNoEarlierRequest(runtime, tx, 'refund', payment, operationId);
  const by = { askedBy: intent.askedByUserId, except: operationId };
  // whoever asked for this refund is not the only one who may have checked: any other person's check helps
  if ((await uncheckedRefundInTheWay(runtime, tx, payment, by)) !== undefined) {
    throw precondition('EARLIER_REFUND_NOT_CHECKED');
  }
}

/**
 * `CONFIRM_NOT_TAKEN` (FIX-COM-005 box 2; G-COM-002-16): the second person confirms that the read a colleague
 * asked for shows that the request never arrived at the provider. Refused for the colleague
 * (`SECOND_PERSON_NEEDED`; the database holds it too), for a read that did not show it (`NOTHING_TO_CONFIRM`) or was replaced (`READ_REPLACED`), while the request may
 * still arrive (`TOO_EARLY`), and when anything says that it did (`REPORT_DISAGREES`).
 *
 * The request is closed as one that took nothing, and its items under this person. No money moves. What that
 * lets happen next is each kind's own rule: the payment of a first hold ends and another card can be entered; a
 * raise can be asked for again, or, when its hold is gone, the payment ends and another card can be entered; a
 * charge can be tried again, and an item goes on saying that it must be; a refund no longer counts against what
 * can still be refunded, and an item says that it is still owed.
 */
async function confirmNeverArrived(
  runtime: CommerceRuntime,
  tx: Transaction,
  input: {
    readonly actor: UserActor;
    readonly paymentId: string;
    readonly operationId: string;
    readonly reason: string;
    readonly checkId: string;
    readonly expectedVersion: unknown;
  },
): Promise<CommandResult<PaymentCommandData>> {
  const { actor, paymentId, operationId, reason, checkId } = input;
  // the request, then the payment: the order of a claim and of a report
  const intent = await runtime.intents.lockIntent(tx, operationId);
  if (intent?.paymentId !== paymentId) throw new AppError(COMMERCE_INTENT_NOT_FOUND);
  const payment = await runtime.payments.lockPayment(tx, paymentId);
  if (payment === undefined) throw new AppError(COMMERCE_PAYMENT_NOT_FOUND);
  requireExpectedVersion(payment.version, input.expectedVersion);
  if (actor.userId === payment.payerUserId) throw notParticipant();
  if ((await organizationsOf(runtime, actor.userId)).includes(payment.payeeOrganizationId)) {
    throw notParticipant();
  }
  // a colleague confirmed it at the same moment
  if (intent.notTakenAt !== null) throw notApplicable('RESOLVED');
  const standing = await notTakenStanding(runtime, tx, intent);
  if (standing === 'NO') throw notApplicable('NOTHING_TO_CONFIRM');
  const check = await runtime.intents.latestNotTakenCheck(tx, operationId);
  if (check?.id !== checkId) throw notApplicable('READ_REPLACED');
  if (!check.nothingTaken) throw notApplicable('NOTHING_TO_CONFIRM');
  if (standing === 'TOO_EARLY' || !(await isReadLateEnough(tx, operationId, check))) {
    throw notApplicable('TOO_EARLY');
  }
  if (await isSaidToHaveArrived(runtime, tx, payment, intent, check)) {
    throw notApplicable('REPORT_DISAGREES');
  }
  if (check.readByUserId === actor.userId) throw notApplicable('SECOND_PERSON_NEEDED');
  if (intent.resolution === null) {
    await openReconciliation(runtime, tx, intent, 'PROVIDER_OUTCOME_UNKNOWN', {
      resolve: true,
      actor: personActor(actor),
    });
  }
  await runtime.intents.confirmNotTaken(tx, {
    operationId,
    check,
    confirmedByUserId: actor.userId,
  });
  if (intent.providerOperation === 'authorize') {
    const ended = endUntakenAuthorization(payment, { basis: 'NOT_TAKEN' });
    await runtime.payments.savePayment(tx, ended.change);
    await handOver(runtime, tx, intent.command, ended.transitions, personActor(actor));
  } else if (
    // the hold of a raise is the payment's own. A new hold that is gone leaves the earlier one as it was
    intent.providerOperation === 'adjustAuthorization' &&
    check.holdGone &&
    payment.state === 'AUTHORIZED'
  ) {
    // nothing can be charged on that hold any more, so the homeowner enters a card again (a new payment)
    const captures = await runtime.payments.listCaptures(tx, paymentId);
    const ended = endUnchargedPayment(payment, { basis: 'HOLD_GONE', captures });
    await runtime.payments.savePayment(tx, ended.change);
    await handOver(runtime, tx, intent.command, ended.transitions, personActor(actor));
  }
  const toldOfOther = await stillTellsOfOtherRequest(runtime, tx, payment);
  // read again: the item may have been opened just now
  const named = (await runtime.intents.loadIntent(tx, operationId)) ?? intent;
  const closed = (await itemsAboutRequest(runtime, tx, named)).filter(
    (i) => i.status === 'OPEN' && !toldOfOther.has(i.id),
  );
  for (const item of closed) await closeItem(runtime, tx, item.id, actor.userId);
  if (intent.providerOperation === 'capture' || intent.providerOperation === 'refund') {
    // the charge, or the refund, is still owed, and nothing else would show it
    await openUnlinkedItem(runtime, tx, intent, 'PROVIDER_NOT_APPLIED', {
      actor: personActor(actor),
    });
  }
  await auditPayment(runtime, tx, {
    actor,
    action: 'payment.reconcile.confirm-not-taken',
    before: payment,
    after: await loadPayment(runtime, tx, paymentId),
    reason,
    extra: {
      operation_id: operationId,
      refund_id: intent.refundId,
      provider_read_id: check.id,
      provider_read_at: check.startedAt.toISOString(),
      read_by_user_id: check.readByUserId,
      confirmed_by_user_id: actor.userId,
      hold_gone: showsOwnHoldGone(intent, check),
      closed_reconciliation_item_ids: closed.map((i) => i.id).join(' '),
    },
  });
  const facts = await readPaymentFacts(runtime, tx, paymentId);
  return Object.freeze({
    outcome: 'changed' as const,
    aggregateId: paymentId,
    data: Object.freeze({ payment: toPaymentDto(facts), result: 'APPLIED' as const }),
  });
}

/**
 * `RECORD_FOUND_REFUND` (FIX-COM-005 box 4): the second person confirms one refund that the provider's whole list
 * showed and that Fixora never asked for. It is recorded as given back, with the amount the provider shows. No
 * money moves. Never the person who asked for the list; not once a newer look at the list replaced it, a report
 * since says that it failed, or a refund that Fixora did ask for may be that very one. The item stays: the list has
 * to be seen to agree before a further refund goes out.
 */
async function confirmFoundRefund(
  runtime: CommerceRuntime,
  tx: Transaction,
  input: Parameters<typeof confirmNeverArrived>[2],
): Promise<CommandResult<PaymentCommandData>> {
  const { actor, paymentId, operationId, checkId } = input;
  const intent = await runtime.intents.lockIntent(tx, operationId);
  if (intent?.paymentId !== paymentId) throw new AppError(COMMERCE_INTENT_NOT_FOUND);
  const payment = await runtime.payments.lockPayment(tx, paymentId);
  if (payment === undefined) throw new AppError(COMMERCE_PAYMENT_NOT_FOUND);
  requireExpectedVersion(payment.version, input.expectedVersion);
  if (actor.userId === payment.payerUserId) throw notParticipant();
  if ((await organizationsOf(runtime, actor.userId)).includes(payment.payeeOrganizationId)) {
    throw notParticipant();
  }
  const found = (await runtime.providerEvents.listFoundRefunds(tx, paymentId)).find(
    (one) => one.id === checkId && one.operationId === operationId,
  );
  if (found === undefined) throw notApplicable('READ_REPLACED');
  if (found.readByUserId === actor.userId) throw notApplicable('SECOND_PERSON_NEEDED');
  const { provider } = payment;
  const { providerReference } = found;
  if (
    await runtime.providerEvents.isRefundReported(tx, 'FAILED', {
      provider,
      providerReference,
      since: found.startedOrder,
    })
  ) {
    throw notApplicable('REPORT_DISAGREES');
  }
  // G-COM-005-42: the list shows another recorded one as failed. This one may have been made in its place, so its
  // record is taken back first
  if (await runtime.providerEvents.isFoundRefundShownFailed(tx, paymentId)) {
    throw notApplicable('RECORDED_REFUND_FAILED');
  }
  const named = { provider, providerReference };
  // the same refund of the provider is recorded once, on one payment
  await runtime.reconciliation.lockProviderObject(tx, provider, providerReference);
  if (await runtime.providerEvents.isProviderRefundKnown(tx, named)) {
    throw notApplicable('RESOLVED');
  }
  if (
    (await runtime.providerEvents.findRefundRequestOfReference(tx, named)) !== undefined ||
    (await isRefundUndecided(runtime, tx, payment))
  ) {
    throw notApplicable('OTHER_REQUEST_UNDECIDED');
  }
  // the money that a colleague wrote down as given back another way may be this very refund (G-COM-005-40)
  await requireNoOutsideRecord(runtime, tx, payment);
  const refunds = await runtime.payments.listRefunds(tx, paymentId);
  const recorded = recordFoundRefund(payment, {
    captures: await runtime.payments.listCaptures(tx, paymentId),
    refunds,
    outside: outsideTotal(payment.currency, refunds),
    amount: found.amount,
    providerReference,
    readByUserId: found.readByUserId,
    confirmedByUserId: actor.userId,
  });
  const refundId = runtime.newId();
  const closedItemIds = await coverOwedRefunds(runtime, tx, paymentId, actor.userId, async () => {
    const saved = await runtime.payments.savePayment(tx, recorded.change);
    await runtime.payments.recordFoundRefund(tx, paymentId, saved.version, {
      refundId,
      found,
      confirmedByUserId: actor.userId,
      recordedAt: runtime.clock(),
    });
  });
  await handOver(runtime, tx, intent.command, recorded.transitions, personActor(actor), [
    { kind: 'REFUND_COMPLETED', paymentId, refundId },
  ]);
  await auditPayment(runtime, tx, {
    actor,
    action: 'payment.refund.record-found',
    before: payment,
    after: await loadPayment(runtime, tx, paymentId),
    reason: input.reason,
    extra: {
      operation_id: operationId,
      refund_id: refundId,
      provider_read_id: found.id,
      provider_read_at: found.startedAt.toISOString(),
      read_by_user_id: found.readByUserId,
      confirmed_by_user_id: actor.userId,
      closed_reconciliation_item_ids: closedItemIds.join(','),
    },
  });
  const facts = await readPaymentFacts(runtime, tx, paymentId);
  return Object.freeze({
    outcome: 'changed' as const,
    aggregateId: paymentId,
    data: Object.freeze({ payment: toPaymentDto(facts), result: 'APPLIED' as const }),
  });
}

/**
 * `TAKE_BACK_FOUND_REFUND` (G-COM-005-42): a refund that was recorded from the provider's list failed there
 * afterwards, so the homeowner does not have the money. The newest look at the whole list shows exactly that refund as
 * failed, and somebody else confirms it than whoever looked and whoever recorded it. The record is taken back for
 * good: it counts against nothing, and what it covered is owed again. No money moves. One that is only missing from
 * the list proves nothing. Not once a report since says anything but that it failed. The alert stays for a person to
 * close, because it can also tell of something else; the list has to be seen to agree before a further refund goes out.
 */
async function confirmFoundRefundFailed(
  runtime: CommerceRuntime,
  tx: Transaction,
  input: Parameters<typeof confirmNeverArrived>[2],
): Promise<CommandResult<PaymentCommandData>> {
  const { actor, paymentId, operationId, checkId } = input;
  const intent = await runtime.intents.lockIntent(tx, operationId);
  if (intent?.paymentId !== paymentId) throw new AppError(COMMERCE_INTENT_NOT_FOUND);
  const payment = await runtime.payments.lockPayment(tx, paymentId);
  if (payment === undefined) throw new AppError(COMMERCE_PAYMENT_NOT_FOUND);
  requireExpectedVersion(payment.version, input.expectedVersion);
  if (actor.userId === payment.payerUserId) throw notParticipant();
  if ((await organizationsOf(runtime, actor.userId)).includes(payment.payeeOrganizationId)) {
    throw notParticipant();
  }
  const look = (await runtime.providerEvents.listFailedFoundLooks(tx, paymentId)).find(
    (one) => one.id === checkId && one.operationId === operationId,
  );
  if (look === undefined) throw notApplicable('READ_REPLACED');
  if (
    await runtime.providerEvents.isRefundReported(tx, 'OTHERWISE', {
      provider: payment.provider,
      providerReference: look.providerReference,
      since: look.startedOrder,
    })
  ) {
    throw notApplicable('REPORT_DISAGREES');
  }
  const back = takeBackRefund(payment, {
    refunds: await runtime.payments.listRefunds(tx, paymentId),
    refundId: look.refundId,
    readByUserId: look.readByUserId,
    recordedByUserId: look.recordedByUserId,
    confirmedByUserId: actor.userId,
  });
  const { openedItemIds } = await takeOutRefund(
    runtime,
    tx,
    { paymentId },
    personActor(actor),
    async () => {
      const saved = await runtime.payments.savePayment(tx, back.change);
      return runtime.payments.takeBackFoundRefund(tx, paymentId, saved.version, {
        look,
        confirmedByUserId: actor.userId,
        completedAt: back.completedAt,
        takenBackAt: runtime.clock(),
      });
    },
  );
  await handOver(runtime, tx, intent.command, back.transitions, personActor(actor));
  await auditPayment(runtime, tx, {
    actor,
    action: 'payment.refund.take-back-found',
    before: payment,
    after: await loadPayment(runtime, tx, paymentId),
    reason: input.reason,
    extra: {
      operation_id: operationId,
      refund_id: look.refundId,
      recorded_as_paid_at: back.completedAt.toISOString(),
      provider_read_id: look.id,
      provider_read_at: look.startedAt.toISOString(),
      read_by_user_id: look.readByUserId,
      recorded_by_user_id: look.recordedByUserId,
      confirmed_by_user_id: actor.userId,
      opened_reconciliation_item_ids: openedItemIds.join(','),
    },
  });
  const facts = await readPaymentFacts(runtime, tx, paymentId);
  return Object.freeze({
    outcome: 'changed' as const,
    aggregateId: paymentId,
    data: Object.freeze({ payment: toPaymentDto(facts), result: 'APPLIED' as const }),
  });
}

/** The confirmations that name what a colleague's look kept, and not a read of one request. */
const CONFIRMS_CHECK = Object.freeze({
  CONFIRM_NOT_TAKEN: confirmNeverArrived,
  RECORD_FOUND_REFUND: confirmFoundRefund,
  TAKE_BACK_FOUND_REFUND: confirmFoundRefundFailed,
});

export async function reconcilePaymentCommand(
  runtime: CommerceRuntime,
  tx: Transaction,
  input: ReconcilePaymentInput,
): Promise<CommandResult<PaymentCommandData>> {
  const name = 'ReconcilePayment';
  const actor = userActor(input.actor, name);
  const paymentId = readId(input.paymentId, 'payment_id');
  const work = async () => {
    const operationId = readId(input.operationId, 'operation_id');
    const action = RECONCILE_ACTIONS.find((known) => known === input.action);
    if (action === undefined) throw requestInvalid(['action']);
    const reason = reasonText(input.reason);
    const providerReadId =
      input.providerReadId === undefined ? null : readId(input.providerReadId, 'provider_read_id');
    // only a confirmation names a read
    if ((action === 'READ' || action === 'SEND_AGAIN') && providerReadId !== null) {
      throw requestInvalid(['provider_read_id']);
    }
    requireProviders(runtime);
    const payment = await runtime.payments.loadPayment(tx, paymentId);
    if (payment === undefined) throw new AppError(COMMERCE_PAYMENT_NOT_FOUND);
    requireExpectedVersion(payment.version, input.expectedVersion);
    if (
      action === 'CONFIRM_NOT_TAKEN' ||
      action === 'RECORD_FOUND_REFUND' ||
      action === 'TAKE_BACK_FOUND_REFUND'
    ) {
      if (providerReadId === null) throw requestInvalid(['provider_read_id']);
      return CONFIRMS_CHECK[action](runtime, tx, {
        actor,
        paymentId,
        operationId,
        reason,
        checkId: providerReadId,
        expectedVersion: input.expectedVersion,
      });
    }
    // another domain is asked outside every lock (as `FreeKeptHold` does)
    const named =
      providerReadId === null
        ? undefined
        : await runtime.keptHolds.loadFalseChargeRead(tx, providerReadId);
    const asksForJob =
      named?.result === 'CHARGED' ||
      (named !== undefined &&
        (payment.state === 'AUTHORIZED' || payment.state === 'CAPTURE_PENDING'));
    const jobEnd = asksForJob ? await jobEndOf(runtime, payment.workOrderId) : null;
    const { intent, byRead } = await intentOf(
      runtime,
      tx,
      paymentId,
      operationId,
      action,
      providerReadId !== null,
    );

    if (action !== 'CONFIRM') {
      // as for the confirmation: both may send a request again, and what a READ shows holds back refunds
      if (actor.userId === payment.payerUserId) throw notParticipant();
      if ((await organizationsOf(runtime, actor.userId)).includes(payment.payeeOrganizationId)) {
        throw notParticipant();
      }
      const sendAgain = action === 'SEND_AGAIN';
      if (sendAgain) await requireRequestToSend(runtime, tx, payment, intent, actor.userId);
      await auditPayment(runtime, tx, {
        actor,
        action: !sendAgain
          ? 'payment.reconcile.read'
          : intent.providerOperation === 'refund'
            ? 'payment.refund.send-again'
            : 'payment.request.send-again',
        before: payment,
        after: payment,
        reason,
        extra: { operation_id: operationId },
      });
      const facts = await paymentFactsNow(runtime, tx, paymentId);
      return Object.freeze({
        outcome: 'unchanged' as const,
        aggregateId: paymentId,
        data: Object.freeze({
          payment: toPaymentDto(facts),
          request: Object.freeze({ operation_id: operationId, status: 'WAITING' as const }),
        }),
        followUp: Object.freeze({
          operationId,
          read: true,
          ...(sendAgain ? { sendAgain: true as const } : {}),
        }),
      });
    }

    if (byRead) {
      const locked = await runtime.payments.lockPayment(tx, paymentId);
      if (locked === undefined) throw new AppError(COMMERCE_PAYMENT_NOT_FOUND);
      requireExpectedVersion(locked.version, input.expectedVersion);
      if (actor.userId === locked.payerUserId) throw notParticipant();
      if ((await organizationsOf(runtime, actor.userId)).includes(locked.payeeOrganizationId)) {
        throw notParticipant();
      }
      return confirmRead(runtime, tx, {
        actor,
        payment: locked,
        intent,
        reason,
        providerReadId,
        jobEnd,
      });
    }
    // a read was named and there is none to confirm any more
    if (providerReadId !== null) throw notApplicable('READ_REPLACED');

    // CONFIRM: PC-5a option B. The recorded result, replayed from the call record (PC-8)
    const result = await readPaymentCall(tx, operationId);
    if (result === undefined) throw notApplicable('NOTHING_TO_CONFIRM');
    if (result.status === 'UNKNOWN') throw notApplicable('OPEN');
    if (result.status !== 'SUCCEEDED' && result.status !== 'DECLINED') {
      throw notApplicable('NOTHING_TO_CONFIRM');
    }
    const fact = result.fact;
    if (fact?.needsConfirmation !== true) throw notApplicable('NOTHING_TO_CONFIRM');
    // G-COM-005-3: an item naming the payment may be inserted below before the payment is saved, so
    // the payment is locked first, after the intent; a payment moved meanwhile is a stale version
    const held = await runtime.payments.lockPayment(tx, paymentId);
    if (held === undefined) throw new AppError(COMMERCE_PAYMENT_NOT_FOUND);
    requireExpectedVersion(held.version, input.expectedVersion);
    // FIX-COM-002 Part 2 (P2-D2): a fact a verified webhook settled is confirmed with Commerce's
    // record of that event as its source (the rules bind a PROVIDER_EVENT source to the evidence's
    // event id); a read-settled fact keeps the item as its source (Part 1, D-6)
    const recordedEvent = await recordedEventOf(runtime, tx, fact, paymentId);
    // the confirmer is Fixora staff (the route), never the payer (the rule) and never a member of
    // the company being paid (FIX-COM-006 third review Maj4), read before the first write
    if (actor.userId === payment.payerUserId) throw notParticipant();
    const organizations = await organizationsOf(runtime, actor.userId);
    if (organizations.includes(payment.payeeOrganizationId)) throw notParticipant();
    // what was found is about one hold, and another one is named (G-COM-005-51)
    if (await isFoundBesideAnother(runtime, tx, intent)) throw notApplicable('REPORT_DISAGREES');
    let item = intent;
    if (intent.reconciliationItemId === null) {
      await openReconciliation(runtime, tx, intent, 'CONFIRMATION_REQUIRED', {
        resolve: false,
        actor: personActor(actor),
      });
      const linked = await runtime.intents.loadIntent(tx, operationId);
      if (linked === undefined) throw new Error('ReconcilePayment: the intent vanished');
      item = linked;
    }
    const itemId = item.reconciliationItemId;
    if (itemId === null) throw new Error('ReconcilePayment: no reconciliation item to resolve');
    const applied = await applyResult(
      runtime,
      tx,
      item,
      result,
      {
        source:
          recordedEvent === null
            ? { kind: 'RECONCILIATION', reconciliationItemId: itemId }
            : {
                kind: 'PROVIDER_EVENT',
                providerEventId: recordedEvent.id,
                eventId: recordedEvent.providerEventId,
              },
        confirmer: { kind: 'PERSON', userId: actor.userId },
      },
      { actor: personActor(actor) },
    );
    const after = await runtime.payments.loadPayment(tx, paymentId);
    if (after === undefined) throw new Error('ReconcilePayment: the payment vanished');
    await auditPayment(runtime, tx, {
      actor,
      action: 'payment.reconcile.confirm',
      before: payment,
      after,
      reason,
      extra: {
        operation_id: operationId,
        reconciliation_item_id: itemId,
        confirmed_by_user_id: actor.userId,
        ...(recordedEvent === null ? {} : { provider_event_id: recordedEvent.id }),
        result: applied.kind,
      },
    });
    const facts = await readPaymentFacts(runtime, tx, paymentId);
    return Object.freeze({
      outcome: applied.kind === 'APPLIED' ? ('changed' as const) : ('unchanged' as const),
      aggregateId: paymentId,
      // APPLIED, ALREADY_APPLIED, or RECONCILIATION when the rules refused the confirmed fact
      data: Object.freeze({ payment: toPaymentDto(facts), result: applied.kind }),
    });
  };
  const { action, operationId } = input;
  return observed(runtime, name, paymentId, () =>
    keepConfirmer(runtime, tx, { action, operationId, userId: actor.userId }, work),
  );
}

/**
 * `ResolveReconciliationItem` (FIX-COM-002 Part 2, plan P2-D3; G-COM-004-8; OD-W6-08 option A,
 * OD-W6-25 option A). A named staff member closes one open item of a payment once nothing is left to
 * settle through `ReconcilePayment`: an item whose intent is already resolved (applied by a later
 * answer or webhook, or handed to a person), or an unlinked item (a conflict or an unknown fact about
 * an intent already applied). It moves no money and no state of the payment: the item's one move,
 * `OPEN` to `RESOLVED` by that person, with a reason in the audit row. An item whose intent is still
 * open is refused (`INTENT_OPEN`): a person settles it by `READ` or `CONFIRM`, which closes it. An older request
 * for a customer record ends with its item, but not while it may still be answered (`ANSWER_EXPECTED`). An
 * item about a payout release intent still open is refused the same way (PR #579 HIGH review,
 * finding 2): the release call may still be on its way. So is an item about the last release of a
 * payout still `RELEASE_PENDING` (`PAYOUT_STUCK`, G-COM-005-9), one of pay that waits for an owner's rule (`PAY_UNDECIDED`), one that shows another captured
 * amount while no payout is set up (`AMOUNT_DIFFERS`; `CheckCaptureAgain` settles it), and the last
 * item that tells of a refund or charge the provider shows as made and nobody recorded
 * (`CONFIRMATION_WAITING`, G-COM-005-13), or of a refund it shows as still pending, or shows a hold or a charge whose payment did not move, or a
 * charge of a hold Fixora never recorded, or tells of a hold still on the card after its job ended
 * (`REQUEST_STUCK`, FIX-COM-005 box 4). The first is judged first: it names the way out.
 * An alert that money may be in the wrong place is refused as well (`OUTSIDE_NEEDS_TWO`): two people end it
 * (`alert-settlement.ts`).
 * Staff, two factors within 15 minutes (the route); never the payer, never a member of the payee
 * company.
 * `expected_version` is the item's version (the record that changes).
 */
export interface ResolveReconciliationItemInput {
  readonly actor: unknown;
  readonly paymentId: unknown;
  readonly reconciliationItemId: unknown;
  readonly reason: unknown;
  readonly expectedVersion?: unknown;
}

export interface ResolveReconciliationItemData {
  readonly payment: ReturnType<typeof toPaymentDto>;
  readonly reconciliation_item: {
    readonly id: string;
    readonly kind: string;
    readonly status: string;
    readonly resolved_by_user_id: string | null;
    readonly resolved_at: string | null;
    readonly version: number;
  };
}

/** The open alerts of the payment's requests that the provider's answers disagree. */
async function openConflicts(
  runtime: CommerceRuntime,
  tx: Transaction,
  intents: readonly ProviderCallIntent[],
): Promise<readonly string[]> {
  const open: string[] = [];
  for (const { operationId } of intents) {
    for (const item of await runtime.reconciliation.listItemsOfOperation(tx, operationId)) {
      if (item.status === 'OPEN' && item.kind === 'PROVIDER_ANSWER_CONFLICT') open.push(item.id);
    }
  }
  return open;
}

async function isRecordSaidFailed(
  runtime: CommerceRuntime,
  tx: Transaction,
  payment: Payment,
  intent: ProviderCallIntent,
): Promise<boolean> {
  if (intent.providerOperation !== 'refund') return false;
  const refunds = await runtime.payments.listRefunds(tx, payment.id);
  const refund = refunds.find((r) => r.id === intent.refundId);
  return refund !== undefined && isRecordedRefundSaidFailed(runtime, tx, payment, refund, intent);
}

/**
 * The customer reference that the payer has already: nothing waits for this older request then, so it ends with its
 * item, but not while its answer may still come. `undefined`: the payer has none.
 */
async function spareRecordOf(
  runtime: CustomerReferenceRuntime,
  tx: Transaction,
  ask: CustomerReferenceIntent,
): Promise<string | undefined> {
  const own = await runtime.profiles.loadProfileReference(
    tx,
    ask.payerUserId,
    ask.provider,
    ask.payeeOrganizationId,
  );
  if (own === undefined) return undefined;
  if ((await readPaymentCallStanding(tx, ask.operationId))?.answerExpected === true) {
    throw notApplicable('ANSWER_EXPECTED');
  }
  return own.providerCustomerReference;
}

export async function resolveReconciliationItemCommand(
  runtime: CustomerReferenceRuntime & PayoutRuntime,
  tx: Transaction,
  input: ResolveReconciliationItemInput,
): Promise<CommandResult<ResolveReconciliationItemData>> {
  const name = 'ResolveReconciliationItem';
  const actor = userActor(input.actor, name);
  const paymentId = readId(input.paymentId, 'payment_id');
  return observed(runtime, name, paymentId, async () => {
    const resolved = await closeItemOfPayment(runtime, tx, {
      name,
      actor,
      paymentId,
      itemId: readId(input.reconciliationItemId, 'reconciliation_item_id'),
      reason: reasonText(input.reason),
      expectedVersion: input.expectedVersion,
    });
    const facts = await readPaymentFacts(runtime, tx, paymentId);
    return Object.freeze({
      outcome: 'changed' as const,
      aggregateId: paymentId,
      data: Object.freeze({
        payment: toPaymentDto(facts),
        reconciliation_item: Object.freeze({
          id: resolved.id,
          kind: resolved.kind,
          status: resolved.status,
          resolved_by_user_id: resolved.resolvedByUserId,
          resolved_at: resolved.resolvedAt?.toISOString() ?? null,
          version: resolved.version,
        }),
      }),
    });
  });
}

export interface CloseItemOfPayment {
  /** The command that closes it. */
  readonly name: string;
  readonly actor: UserActor;
  readonly paymentId: string;
  readonly itemId: string;
  readonly reason: string;
  readonly expectedVersion: unknown;
  /** A step of the two people who settle an alert outside Fixora; without it one person closes the item. */
  readonly step?: SettlementStep;
}

/**
 * Closes one open item of a payment, or takes the step of two people that ends in that; the item is then still open
 * when it was only stated. Every refusal below holds for both ways: a statement never lifts one of them.
 */
export async function closeItemOfPayment(
  runtime: CustomerReferenceRuntime & PayoutRuntime,
  tx: Transaction,
  input: CloseItemOfPayment,
): Promise<ReconciliationItem> {
  const { name, actor, paymentId, itemId, reason, step } = input;
  const payment = await runtime.payments.loadPayment(tx, paymentId);
  if (payment === undefined) throw new AppError(COMMERCE_PAYMENT_NOT_FOUND);
  // the resolver is Fixora staff (the route), never the payer and never a member of the company
  // being paid (as the confirmer, FIX-COM-006 third review Maj4), checked before the item is read
  if (actor.userId === payment.payerUserId) throw notParticipant();
  const organizations = await organizationsOf(runtime, actor.userId);
  if (organizations.includes(payment.payeeOrganizationId)) throw notParticipant();
  // the intent first, FOR UPDATE, as every advance and ReconcilePayment lock it (review M2), so a
  // resolve and an advance deciding the same item run one after the other
  // review MINOR-1: the linked intent, or the operation an unlinked item was recorded for
  // (`reconciliation_item_operations`), whose advance may reuse the item while it is OPEN
  const intents = await runtime.intents.listIntentsForPayment(tx, paymentId);
  const linkedOperation =
    intents.find((intent) => intent.reconciliationItemId === itemId)?.operationId ??
    (await runtime.reconciliation.operationOfItem(tx, itemId));
  let operationId: string | null = null;
  let request: ProviderCallIntent | undefined;
  let release: PayoutReleaseIntent | undefined;
  let payout: Payout | undefined;
  // G-COM-002-9: a customer record the provider never made; its ask ends with the item
  let untaken: string | null = null;
  // or one that nothing waits for. It ends when the item is closed, not when one of two people only states something
  let spare: { readonly ask: CustomerReferenceIntent; readonly recorded: string } | undefined;
  if (linkedOperation !== undefined) {
    const locked = await runtime.intents.lockIntent(tx, linkedOperation);
    if (locked?.paymentId === paymentId) {
      if (locked.resolution === null) throw notApplicable('INTENT_OPEN');
      // G-COM-005-13: the last item that tells of money shown as moved stays until it is recorded
      // G-COM-005-37: so does the one that tells of a recorded refund that is said to have failed
      if (
        (await isShownDoneOnly(runtime, tx, locked)) ||
        (await isRecordSaidFailed(runtime, tx, payment, locked))
      ) {
        const telling = (await itemsAboutRequest(runtime, tx, locked)).filter(
          (i) => i.status === 'OPEN' && AWAITS_PERSON.has(i.kind),
        );
        if (telling.length === 1 && telling[0]?.id === itemId) {
          throw notApplicable('CONFIRMATION_WAITING');
        }
      }
      operationId = locked.operationId;
      request = locked;
    } else if (locked === undefined) {
      // PR #579 HIGH review, finding 2: an item a payout release's advance opened names the
      // release intent's operation; it is locked as that advance locks it, and an open one refuses
      release = await runtime.releaseIntents.lockReleaseIntent(tx, linkedOperation);
      payout =
        release === undefined
          ? undefined
          : await runtime.payoutRecords.loadPayout(tx, release.payoutId);
      if (release !== undefined && payout?.paymentId === paymentId) {
        if (release.resolution === null) throw notApplicable('INTENT_OPEN');
        // G-COM-005-9: no command moves this payout any more, so its item is all that shows it
        if (await isStuck(runtime, tx, payout, release)) throw notApplicable('PAYOUT_STUCK');
        // G-COM-005-19: only the provider's own record settles this one, so its item stays until then
        if (await isOutcomeUndecided(runtime, tx, payout, release)) {
          throw notApplicable('PAYOUT_STUCK');
        }
        operationId = release.operationId;
      }
      // FIX-COM-002 Part 15 (P15-D4): closing the item of an unclear customer-reference ask alone
      // would leave the payer held with nothing showing it
      const ask = await runtime.customerReferences.lockIntent(tx, linkedOperation);
      if (ask?.paymentId === paymentId) {
        if (ask.resolution === null) {
          const recorded = await spareRecordOf(runtime, tx, ask);
          if (recorded !== undefined) spare = { ask, recorded };
          else if (await mayEndUntaken(runtime, tx, itemId, ask.operationId)) {
            untaken = ask.operationId;
          } else throw notApplicable('INTENT_OPEN');
        }
        operationId = ask.operationId;
      }
    }
  }
  // FR-10: a recorded refund without a request is said to have failed, and this is the last alert about it. One
  // about another refund, or about a hold, says nothing of this one. Or one whose record was taken back is said to
  // be paid (G-COM-005-42), and this is the payment's last alert
  const paidOnceMore =
    request !== undefined &&
    (await runtime.providerEvents.listPaidOnceMore(tx, paymentId)).length > 0;
  if (
    request !== undefined &&
    (paidOnceMore || (await foundRefundsSaidFailed(runtime, tx, payment)).length > 0)
  ) {
    // two people who close the last two at the same moment
    await runtime.payments.lockPayment(tx, paymentId);
    const open = paidOnceMore ? await openConflicts(runtime, tx, intents) : [];
    if (
      (open.length === 1 && open[0] === itemId) ||
      (await lastAlertsOfFoundRefunds(runtime, tx, payment)).has(itemId)
    ) {
      throw notApplicable('CONFIRMATION_WAITING');
    }
  }
  const item = await runtime.reconciliation.loadReconciliationItem(tx, itemId);
  if (item?.paymentId !== paymentId) throw new AppError(COMMERCE_RECONCILIATION_ITEM_NOT_FOUND);
  requireExpectedVersion(item.version, input.expectedVersion);
  if (item.status !== 'OPEN') throw notApplicable('RESOLVED');
  // G-COM-002-23: the provider showed the refund as still pending, and not as not paid since
  if (request !== undefined && (await mayStillBePaid(runtime, tx, request, item))) {
    throw notApplicable('CONFIRMATION_WAITING');
  }
  // G-COM-005-24: the hold of an ended payment was said to be charged, and this item is all that shows it
  if (await isLastSignOfEndedCharge(runtime, tx, payment, item)) {
    throw notApplicable('REQUEST_STUCK');
  }
  // ADR-0023 RH-14: another hold of this payment was said to be charged, and this item is all that shows it
  if (await isLastSignOfChargedHold(runtime, tx, payment, item)) {
    throw notApplicable('REQUEST_STUCK');
  }
  // G-COM-004-1: nobody decided yet what becomes of the hold, and this item is all that says so
  if (await isUndecidedHold(runtime, tx, payment, item)) throw notApplicable('REQUEST_STUCK');
  // G-COM-002-27: nobody decided yet who gets the charge of an ended job, and this item is all that says so
  if (await isUndecidedCharge(runtime, tx, payment, item)) throw notApplicable('REQUEST_STUCK');
  // G-COM-005-34: a dispute check holds this payout back, and this item is all that shows it
  if (await isSignOfHeldPayout(runtime, tx, payment, item)) throw notApplicable('PAYOUT_STUCK');
  // FIX-COM-005 box 4: the company's pay still waits for an owner's rule, and this item is all that says so
  if (await isSignOfUndecidedPay(runtime, tx, payment, item)) throw notApplicable('PAY_UNDECIDED');
  let ended: PaymentResult | undefined;
  if (
    request !== undefined &&
    (await isLastSignOfStuckRequest(runtime, tx, payment, request, item))
  ) {
    if (step !== undefined) throw notApplicable('REQUEST_STUCK');
    // G-COM-005-14: no charge was ever sent and the hold ran out. There is no call to ask the provider
    // about, so closing the last item ends the payment, and a card may be entered again
    const held = await runtime.payments.lockPayment(tx, paymentId);
    const attempts = (await runtime.intents.listIntentsForPayment(tx, paymentId)).filter(
      isCaptureAttempt,
    );
    if (held === undefined || !(await neverChargedAndLapsed(runtime, tx, held, attempts))) {
      throw notApplicable('REQUEST_STUCK');
    }
    ended = endUnchargedPayment(held, {
      basis: 'NEVER_SENT_AND_LAPSED',
      captures: await runtime.payments.listCaptures(tx, paymentId),
    });
    await runtime.payments.savePayment(tx, ended.change);
    await handOver(runtime, tx, name, ended.transitions, personActor(actor));
  }
  // G-COM-005-9: no payout is set up while the amounts differ, so this item is all that shows it
  if (showsDifference(item) && (await differingCapture(runtime, tx, paymentId)) !== undefined) {
    throw notApplicable('AMOUNT_DIFFERS');
  }
  // the payment before the item, as every command that closes items under the payment's lock
  const locked = await runtime.payments.lockPayment(tx, paymentId);
  if (locked === undefined) throw new Error(`${name}: the payment vanished`);
  // an alert that money may be in the wrong place: one person cannot click it away
  let settled: ItemSettlement | undefined;
  if (ended === undefined) {
    const about = { payment: locked, request, release, payout };
    const meaning =
      (await twoNeededFor(runtime, tx, item, about)) ??
      // G-COM-005-56: whatever the alert says, more payouts or more requests are named than fit together
      (release !== undefined &&
      payout !== undefined &&
      (await isPayoutContested(runtime, tx, payout, release))
        ? 'PAYOUT_SAID_OTHERWISE'
        : null);
    if (step === undefined) {
      if (meaning !== null) throw notApplicable('OUTSIDE_NEEDS_TWO');
    } else {
      if (meaning === null) throw notApplicable('ONE_PERSON_CLOSES');
      await lockItemAsRead(runtime, tx, item);
      settled = await step(tx, {
        item,
        evidence: await evidenceOfItem(runtime, tx, item, meaning, about),
        operationId,
      });
      if (settled === undefined) return item;
    }
  }
  if (spare !== undefined) {
    const { ask, recorded } = spare;
    if (!(await endSpareCustomerAsk(runtime, tx, actor, payment, ask, recorded, name))) {
      throw notApplicable('ANSWER_EXPECTED');
    }
  }
  const leaves =
    request === undefined || ended !== undefined
      ? 'FREE'
      : await closingOfChargeItem(runtime, tx, payment, request, item);
  const resolve = () =>
    runtime.reconciliation.resolveReconciliationItem(tx, {
      id: item.id,
      version: item.version,
      resolvedByUserId: actor.userId,
      resolvedAt: runtime.clock(),
    });
  const { closed: resolved, openedItemIds } =
    request?.providerOperation === 'refund'
      ? await closeRefundItem(runtime, tx, request, personActor(actor), resolve)
      : { closed: await resolve(), openedItemIds: [] };
  // G-COM-005-15: the item tells of a report that came while the person was closing it
  if (request !== undefined && (await isClosedBeforeNews(runtime, tx, request, item.id))) {
    throw new AppError(VERSION_CONFLICT, { details: { current_version: item.version } });
  }
  if (request !== undefined && leaves !== 'FREE' && leaves !== 'STUCK') {
    // G-COM-005-14: the doubt is settled, and the declined charge still needs somebody
    await openUnlinkedItem(runtime, tx, request, leaves, { actor: personActor(actor) });
  }
  if (untaken !== null) {
    await runtime.customerReferences.resolveIntent(tx, untaken, 'NOT_APPLIED', runtime.clock());
    await auditPayment(runtime, tx, {
      actor,
      action: 'payment.customer-reference.close',
      before: payment,
      after: payment,
      extra: { operation_id: untaken, reconciliation_item_id: item.id },
    });
  }
  await auditPayment(runtime, tx, {
    actor,
    action: 'payment.reconciliation-item.resolve',
    before: payment,
    after: ended === undefined ? payment : await loadPayment(runtime, tx, paymentId),
    reason,
    extra: {
      ...(ended === undefined ? {} : { payment_ended: 'NEVER_SENT_AND_LAPSED' }),
      reconciliation_item_id: item.id,
      reconciliation_kind: item.kind,
      operation_id: operationId,
      provider_event_id: item.providerEventId,
      ...settledBy(settled),
      item_version_before: item.version,
      item_version_after: resolved.version,
      ...(openedItemIds.length === 0
        ? {}
        : { opened_reconciliation_item_ids: openedItemIds.join(',') }),
    },
  });
  // the last item about a dispute is closed: a payout that the check holds back is told of by its own item
  await tellOfHeldPayouts(runtime, tx, locked, name, personActor(actor));
  return resolved;
}
