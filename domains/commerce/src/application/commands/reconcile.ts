import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import {
  type ClosedCallRead,
  type PaymentProviderFact,
  latestClosedCallRead,
  listOwnAnswers,
  readPaymentCall,
} from '@fixora/platform-payments';

import type { Payment, ProviderCallIntent } from '../../domain/aggregates/model.js';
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
  endUntakenAuthorization,
} from '../../domain/state-machines/payment-operations.js';
import { toPaymentDto } from '../queries/dto.js';
import { readPaymentFacts } from '../queries/facts.js';
import {
  applyFact,
  applyResult,
  closeItem,
  openReconciliation,
  openUnlinkedItem,
} from './advance.js';
import { isCaptureAttempt } from './capture-attempts.js';
import { differingCapture, showsDifference } from './capture-check.js';
import {
  AWAITS_PERSON,
  holdReportedSince,
  isHoldReportedCharged,
  isShownDoneOnly,
  itemsAboutRequest,
  mayStillBePaid,
  reportDisagreesWithRead,
  sentFeesDiffer,
  wrongHoldReference,
} from './provider-record.js';
import type { PaymentCommandData } from './payment-commands.js';
import type { PayoutRuntime } from './payout-commands.js';
import { isStuck } from './payout-stuck.js';
import { isEverSaidCharged, neverChargedAndLapsed } from './ended-payments.js';
import { holdsOfPayment, isKeptHoldSaidCharged, readStandingOf } from './false-charge.js';
import { KEPT_HOLD_ITEM, endOpenDecision } from './kept-hold-end.js';
import { reasonText } from './reason-text.js';
import {
  closingOfChargeItem,
  isLastSignOfEndedCharge,
  isLastSignOfStuckRequest,
  isUndecidedHold,
} from './stuck-requests.js';
import { readReleaseStanding } from './hold-release.js';
import { type CustomerReferenceRuntime, mayEndUntaken } from './held-asks.js';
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
 * kept hold of an ended job that second person also takes a charge into the record that the report told of.
 */
export const RECONCILE_ACTIONS = Object.freeze(['READ', 'CONFIRM'] as const);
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
  if (standing === 'NO') throw notApplicable('RESOLVED');
  return { intent, byRead: true };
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
  const about = await itemsAboutRequest(runtime, tx, intent);
  if (
    about.some((i) => i.kind === 'PROVIDER_ANSWER_CONFLICT' && i.resolvedByUserId === actor.userId)
  ) {
    throw notApplicable('SECOND_PERSON_NEEDED');
  }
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
}

/**
 * CONFIRM of a hold of another amount than asked (G-COM-005-15): the read this person saw showed it
 * gone, so the payment ends and a card may be entered again. The word of a person alone is never
 * enough: without such a read, when a report told of the hold since, or when one ever told of a charge
 * of it, nothing moves. No card was
 * declined, so nothing is announced about the homeowner.
 */
async function confirmHoldGone(
  runtime: CommerceRuntime,
  tx: Transaction,
  input: ConfirmReadInput,
  read: ClosedCallRead,
): Promise<CommandResult<PaymentCommandData>> {
  const { actor, payment, intent } = input;
  const holdReference = await wrongHoldReference(runtime, tx, intent);
  if (holdReference === undefined || read.finding !== 'DECLINED') {
    throw notApplicable('NOTHING_TO_CONFIRM');
  }
  // the customer may have paid with this hold: whenever that was reported, no newer read answers it
  if (await isHoldReportedCharged(runtime, tx, intent)) throw notApplicable('CHARGE_REPORTED');
  if (
    await holdReportedSince(runtime, tx, {
      provider: payment.provider,
      intent,
      holdReference,
      readAt: read.readAt,
    })
  ) {
    throw notApplicable('REPORT_DISAGREES');
  }
  if (intent.resolution === null) {
    // the call's own answer was lost: the request is closed with a person, never as applied
    await openReconciliation(runtime, tx, intent, 'CONFIRMATION_REQUIRED', {
      resolve: true,
      actor: personActor(actor),
    });
  }
  return endPayment(
    runtime,
    tx,
    input,
    read,
    endUntakenAuthorization(payment, { basis: 'WRONG_HOLD_GONE' }),
  );
}

/**
 * CONFIRM that the hold of a payment that waits for its charge is gone (G-COM-005-14): the read this
 * person saw showed it cancelled, so nothing was charged and nothing can be any more. The payment ends and
 * a card may be entered again. Whenever anything said that the hold was charged, nothing moves.
 */
async function confirmHoldEnded(
  runtime: CommerceRuntime,
  tx: Transaction,
  input: ConfirmReadInput,
  read: ClosedCallRead,
): Promise<CommandResult<PaymentCommandData>> {
  const { actor, payment, intent } = input;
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
  return endPayment(runtime, tx, input, read, ended);
}

/**
 * CONFIRM by another person that the hold of an ended payment is gone although it was reported as charged
 * (FIX-COM-005 box 4): every report from before the read no longer counts, so a card may be entered again.
 * Nothing about the payment moves, and it stays ended. For the kept hold of an ended job the same, also when the
 * read shows it still on the card: staff then decide about it as usual. Never when a charge of the hold was disputed, and never
 * when it was reported again since the read began. The case of a kept hold stays open: that is another decision.
 */
async function confirmFalseCharge(
  runtime: CommerceRuntime,
  tx: Transaction,
  input: ConfirmReadInput,
  read: ClosedCallRead,
): Promise<CommandResult<PaymentCommandData>> {
  const { actor, payment, intent } = input;
  const kept = await runtime.keptHolds.loadFalseChargeRead(tx, read.id);
  const notCharged =
    read.finding === 'DECLINED' || (payment.state !== 'AUTH_FAILED' && read.ofHold === 'HELD');
  if (!notCharged || kept?.result !== 'FALSE' || kept.confirmed) {
    throw notApplicable('NOTHING_TO_CONFIRM');
  }
  if (kept.readByUserId === actor.userId) throw notApplicable('SECOND_PERSON_NEEDED');
  const holdReferences = await holdsOfPayment(runtime, tx, payment, intent);
  const { provider } = payment;
  if (await runtime.providerEvents.isDisputedCharge(tx, { provider, references: holdReferences })) {
    throw notApplicable('CHARGE_REPORTED');
  }
  const intents = await runtime.intents.listIntentsForPayment(tx, payment.id);
  if (
    await runtime.providerEvents.hasReportedCharge(tx, {
      paymentId: payment.id,
      provider,
      operationIds: intents.map((i) => i.operationId),
      holdReferences,
      since: read.readAt,
    })
  ) {
    throw notApplicable('REPORT_DISAGREES');
  }
  await runtime.keptHolds.confirmFalseChargeRead(tx, read.id, {
    userId: actor.userId,
    at: runtime.clock(),
  });
  // something else still says it: a later answer or read of a charge of this payment
  if (await isEverSaidCharged(runtime, tx, payment)) throw notApplicable('REPORT_DISAGREES');
  const items = (
    await runtime.reconciliation.listReconciliationItemsForPayment(tx, payment.id)
  ).filter((item) => item.status === 'OPEN' && item.kind !== KEPT_HOLD_ITEM);
  for (const { id } of items) await closeItem(runtime, tx, id, actor.userId);
  await auditPayment(runtime, tx, {
    actor,
    action: 'payment.reconcile.false-charge',
    before: payment,
    after: payment,
    reason: input.reason,
    extra: {
      operation_id: intent.operationId,
      closed_reconciliation_item_ids: items.map((item) => item.id).join(','),
      read_by_user_id: kept.readByUserId,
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

/**
 * CONFIRM by another person that the kept hold of an ended job was charged, as it was reported (FIX-COM-005 box
 * 4). Fixora never asked for that charge, or the provider refused what Fixora asked for. What the provider
 * shows is recorded, also when it is less than the hold, with no fee and so no payout; then it can be refunded as
 * any other. A report since the read that says something else stops it. A dispute does not: it is kept with no
 * payment until its charge is recorded, and the regular check then joins it or gives it to a person.
 */
async function confirmKeptHoldCharged(
  runtime: CommerceRuntime,
  tx: Transaction,
  input: ConfirmReadInput,
  read: ClosedCallRead,
): Promise<CommandResult<PaymentCommandData>> {
  const { actor, payment, intent } = input;
  const kept = await runtime.keptHolds.loadFalseChargeRead(tx, read.id);
  const fact = read.holdCharge;
  if (fact === null || kept?.result !== 'CHARGED' || kept.confirmed) {
    throw notApplicable('NOTHING_TO_CONFIRM');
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
  const saysOtherwise = reports.some(
    (report) =>
      report.storedAt.getTime() >= read.readAt.getTime() &&
      (report.outcome === 'DECLINED' ||
        (report.outcome === 'CONFIRMED' &&
          (report.providerReference !== fact.providerReference ||
            report.amount?.amountMinor !== fact.amount?.amountMinor ||
            report.amount?.currency !== fact.amount?.currency))),
  );
  if (saysOtherwise) throw notApplicable('REPORT_DISAGREES');
  const items = (
    await runtime.reconciliation.listReconciliationItemsForPayment(tx, payment.id)
  ).filter((item) => item.status === 'OPEN');
  const [first, ...others] = items.map((item) => item.id);
  // the kept hold always has an open item: without one nobody could have asked
  if (first === undefined) throw notApplicable('RESOLVED');
  const confirmed = confirmReportedCharge(payment, {
    authorizations: await runtime.payments.listAuthorizations(tx, payment.id),
    captures: await runtime.payments.listCaptures(tx, payment.id),
    fact: { evidence: fact, source: { kind: 'RECONCILIATION', reconciliationItemId: first } },
    askedUnder: intent.operationId,
    heldAsk: intent.amount,
    confirmer: { kind: 'PERSON', userId: actor.userId },
    appliedAt: runtime.clock(),
  });
  if (confirmed.outcome === 'ALREADY_APPLIED') throw notApplicable('RESOLVED');
  await runtime.keptHolds.confirmFalseChargeRead(tx, read.id, {
    userId: actor.userId,
    at: runtime.clock(),
  });
  // a proposal, or a decided charge that took nothing, is over: this is the charge of the hold
  await endOpenDecision(runtime, tx, payment.id);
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
  return settled(runtime, tx, input, read, [first, ...others], {
    read_by_user_id: kept.readByUserId,
    provider_showed: read.ofHold,
  });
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
  if (await reportDisagreesWithRead(runtime, tx, { provider, intent, fact, readAt: read.readAt })) {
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
 * was charged, also the answer to the release itself, nothing moves.
 */
async function confirmReleaseEnded(
  runtime: CommerceRuntime,
  tx: Transaction,
  input: ConfirmReadInput,
  read: ClosedCallRead,
): Promise<CommandResult<PaymentCommandData>> {
  const { payment, intent } = input;
  if (read.finding === 'SUCCEEDED') return confirmHoldCharged(runtime, tx, input, read);
  if (read.finding !== 'DECLINED') throw notApplicable('NOTHING_TO_CONFIRM');
  // "declined" to a release says that the hold was charged (ADR-0023)
  const reports = await runtime.providerEvents.listRequestReports(tx, {
    provider: payment.provider,
    subject: 'AUTHORIZATION_RELEASE',
    operationIds: [intent.operationId],
    providerReference: null,
  });
  if (
    (await readPaymentCall(tx, intent.operationId))?.status === 'DECLINED' ||
    (await listOwnAnswers(tx, intent.operationId)).some((own) => own.state === 'DECLINED') ||
    reports.some((report) => report.outcome === 'DECLINED')
  ) {
    throw notApplicable('CHARGE_REPORTED');
  }
  const standing = await readReleaseStanding(runtime, tx, payment);
  if (!standing.chargeRuledOut) throw notApplicable('CHARGE_REPORTED');
  return endPayment(runtime, tx, input, read, endRefusedRelease(payment, { standing }));
}

/** The payment ends by what a person confirmed: its open items are closed, and the read is audited. */
async function endPayment(
  runtime: CommerceRuntime,
  tx: Transaction,
  input: ConfirmReadInput,
  read: ClosedCallRead,
  ended: PaymentResult,
): Promise<CommandResult<PaymentCommandData>> {
  const { actor, intent } = input;
  const items = await itemsToSettle(runtime, tx, intent, actor);
  await runtime.payments.savePayment(tx, ended.change);
  await handOver(runtime, tx, intent.command, ended.transitions, personActor(actor));
  return settled(runtime, tx, input, read, items);
}

/** What a confirmed read settled: its open items are closed, and the read is audited. */
async function settled(
  runtime: CommerceRuntime,
  tx: Transaction,
  { actor, payment, intent, reason }: ConfirmReadInput,
  read: ClosedCallRead,
  items: readonly [string, ...string[]],
  extra: Readonly<Record<string, string | null>> = {},
): Promise<CommandResult<PaymentCommandData>> {
  for (const id of items) await closeItem(runtime, tx, id, actor.userId);
  await auditPayment(runtime, tx, {
    actor,
    action: 'payment.reconcile.confirm',
    before: payment,
    after: await loadPayment(runtime, tx, payment.id),
    reason,
    extra: {
      ...extra,
      operation_id: intent.operationId,
      reconciliation_item_id: items[0],
      closed_reconciliation_item_ids: items.join(','),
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
  if (intent.providerOperation === 'authorize') {
    if (payment.state === 'AUTH_FAILED') return confirmFalseCharge(runtime, tx, input, read);
    if (await isKeptHoldSaidCharged(runtime, tx, payment)) {
      return read.ofHold === 'CHARGED'
        ? confirmKeptHoldCharged(runtime, tx, input, read)
        : confirmFalseCharge(runtime, tx, input, read);
    }
    return confirmHoldGone(runtime, tx, input, read);
  }
  if (intent.providerOperation === 'releaseAuthorization') {
    return confirmReleaseEnded(runtime, tx, input, read);
  }
  const fact = read.fact;
  // a refund that was not paid was recorded so already; a hold that is gone ends its payment
  if (read.finding === 'DECLINED' && intent.providerOperation === 'capture') {
    return confirmHoldEnded(runtime, tx, input, read);
  }
  if (fact?.outcome !== 'CONFIRMED') throw notApplicable('NOTHING_TO_CONFIRM');
  if (
    await reportDisagreesWithRead(runtime, tx, {
      provider: payment.provider,
      intent,
      fact,
      readAt: read.readAt,
    })
  ) {
    throw notApplicable('REPORT_DISAGREES');
  }
  // nobody can say which fee the provider took, so nobody records the split: a person keeps the item
  if (await sentFeesDiffer(runtime, tx, intent)) throw notApplicable('FEES_DIFFER');
  const [itemId, ...others] = await itemsToSettle(runtime, tx, intent, actor);
  const open = [itemId, ...others];
  const applied = await applyFact(runtime, tx, intent, fact, {
    source: { kind: 'RECONCILIATION', reconciliationItemId: itemId },
    confirmer: { kind: 'PERSON', userId: actor.userId },
  });
  if (applied === 'ALREADY_APPLIED' || applied === 'DIFFERS') throw notApplicable('RESOLVED');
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
  // what the provider shows answers every open question about this refund, or about this charge
  for (const id of open) await closeItem(runtime, tx, id, actor.userId);
  const after = await runtime.payments.loadPayment(tx, payment.id);
  if (after === undefined) throw new Error('ReconcilePayment: the payment vanished');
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
      closed_reconciliation_item_ids: open.join(','),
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

export async function reconcilePaymentCommand(
  runtime: CommerceRuntime,
  tx: Transaction,
  input: ReconcilePaymentInput,
): Promise<CommandResult<PaymentCommandData>> {
  const name = 'ReconcilePayment';
  const actor = userActor(input.actor, name);
  const paymentId = readId(input.paymentId, 'payment_id');
  return observed(runtime, name, paymentId, async () => {
    const operationId = readId(input.operationId, 'operation_id');
    const action = input.action;
    if (action !== 'READ' && action !== 'CONFIRM') throw requestInvalid(['action']);
    const reason = reasonText(input.reason);
    const providerReadId =
      input.providerReadId === undefined ? null : readId(input.providerReadId, 'provider_read_id');
    // only a confirmation names a read
    if (action === 'READ' && providerReadId !== null) throw requestInvalid(['provider_read_id']);
    requireProviders(runtime);
    const payment = await runtime.payments.loadPayment(tx, paymentId);
    if (payment === undefined) throw new AppError(COMMERCE_PAYMENT_NOT_FOUND);
    requireExpectedVersion(payment.version, input.expectedVersion);
    const { intent, byRead } = await intentOf(
      runtime,
      tx,
      paymentId,
      operationId,
      providerReadId !== null,
    );

    if (action === 'READ') {
      // as for the confirmation: a READ may send the request again, and what it shows holds back refunds
      if (actor.userId === payment.payerUserId) throw notParticipant();
      if ((await organizationsOf(runtime, actor.userId)).includes(payment.payeeOrganizationId)) {
        throw notParticipant();
      }
      await auditPayment(runtime, tx, {
        actor,
        action: 'payment.reconcile.read',
        before: payment,
        after: payment,
        reason,
        extra: { operation_id: operationId },
      });
      const facts = await readPaymentFacts(runtime, tx, paymentId);
      return Object.freeze({
        outcome: 'unchanged' as const,
        aggregateId: paymentId,
        data: Object.freeze({
          payment: toPaymentDto(facts),
          request: Object.freeze({ operation_id: operationId, status: 'WAITING' as const }),
        }),
        followUp: Object.freeze({ operationId, read: true }),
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
  });
}

/**
 * `ResolveReconciliationItem` (FIX-COM-002 Part 2, plan P2-D3; G-COM-004-8; OD-W6-08 option A,
 * OD-W6-25 option A). A named staff member closes one open item of a payment once nothing is left to
 * settle through `ReconcilePayment`: an item whose intent is already resolved (applied by a later
 * answer or webhook, or handed to a person), or an unlinked item (a conflict or an unknown fact about
 * an intent already applied). It moves no money and no state of the payment: the item's one move,
 * `OPEN` to `RESOLVED` by that person, with a reason in the audit row. An item whose intent is still
 * open is refused (`INTENT_OPEN`): a person settles it by `READ` or `CONFIRM`, which closes it. An
 * item about a payout release intent still open is refused the same way (PR #579 HIGH review,
 * finding 2): the release call may still be on its way. So is an item about the last release of a
 * payout still `RELEASE_PENDING` (`PAYOUT_STUCK`, G-COM-005-9), one that shows another captured
 * amount while no payout is set up (`AMOUNT_DIFFERS`; `CheckCaptureAgain` settles it), and the last
 * item that tells of a refund or charge the provider shows as made and nobody recorded
 * (`CONFIRMATION_WAITING`, G-COM-005-13), or of a refund it shows as still pending, or shows a hold or a charge whose payment did not move, or a
 * charge of a hold Fixora never recorded, or tells of a hold still on the card after its job ended
 * (`REQUEST_STUCK`, FIX-COM-005 box 4). The first is judged first: it names the way out.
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

export async function resolveReconciliationItemCommand(
  runtime: CustomerReferenceRuntime & Pick<PayoutRuntime, 'releaseIntents' | 'payoutRecords'>,
  tx: Transaction,
  input: ResolveReconciliationItemInput,
): Promise<CommandResult<ResolveReconciliationItemData>> {
  const name = 'ResolveReconciliationItem';
  const actor = userActor(input.actor, name);
  const paymentId = readId(input.paymentId, 'payment_id');
  return observed(runtime, name, paymentId, async () => {
    const itemId = readId(input.reconciliationItemId, 'reconciliation_item_id');
    const reason = reasonText(input.reason);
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
    // G-COM-002-9: a customer record the provider never made; its ask ends with the item
    let untaken: string | null = null;
    if (linkedOperation !== undefined) {
      const locked = await runtime.intents.lockIntent(tx, linkedOperation);
      if (locked?.paymentId === paymentId) {
        if (locked.resolution === null) throw notApplicable('INTENT_OPEN');
        // G-COM-005-13: the last item that tells of money shown as moved stays until it is recorded
        if (await isShownDoneOnly(runtime, tx, locked)) {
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
        const release = await runtime.releaseIntents.lockReleaseIntent(tx, linkedOperation);
        const payout =
          release === undefined
            ? undefined
            : await runtime.payoutRecords.loadPayout(tx, release.payoutId);
        if (release !== undefined && payout?.paymentId === paymentId) {
          if (release.resolution === null) throw notApplicable('INTENT_OPEN');
          // G-COM-005-9: no command moves this payout any more, so its item is all that shows it
          if (await isStuck(runtime, tx, payout, release)) throw notApplicable('PAYOUT_STUCK');
          operationId = release.operationId;
        }
        // FIX-COM-002 Part 15 (P15-D4): closing the item of an unclear customer-reference ask alone
        // would leave the payer held with nothing showing it
        const ask = await runtime.customerReferences.lockIntent(tx, linkedOperation);
        if (ask?.paymentId === paymentId) {
          if (ask.resolution === null) {
            if (!(await mayEndUntaken(runtime, tx, itemId, ask.operationId))) {
              throw notApplicable('INTENT_OPEN');
            }
            untaken = ask.operationId;
          }
          operationId = ask.operationId;
        }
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
    // G-COM-004-1: nobody decided yet what becomes of the hold, and this item is all that says so
    if (await isUndecidedHold(runtime, tx, payment, item)) throw notApplicable('REQUEST_STUCK');
    let ended: PaymentResult | undefined;
    if (
      request !== undefined &&
      (await isLastSignOfStuckRequest(runtime, tx, payment, request, item))
    ) {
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
    const leaves =
      request === undefined || ended !== undefined
        ? 'FREE'
        : await closingOfChargeItem(runtime, tx, payment, request, item);
    const resolved = await runtime.reconciliation.resolveReconciliationItem(tx, {
      id: item.id,
      version: item.version,
      resolvedByUserId: actor.userId,
      resolvedAt: runtime.clock(),
    });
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
        item_version_before: item.version,
        item_version_after: resolved.version,
      },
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
