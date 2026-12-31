import type { Transaction } from '@fixora/platform-database';
import { getContext, runWithContext } from '@fixora/platform-observability';
import { equals } from '@fixora/money';
import {
  type EventOrder,
  type NamedPayoutRequest,
  type PaymentProviderFact,
  type PaymentWebhookFact,
  findCallOfAnswer,
  heldOperationIdOf,
  isPaymentProviderFact,
  latestClosedCallRead,
  markAnswerCompared,
  readPaymentCall,
  readPaymentCallStanding,
} from '@fixora/platform-payments';
import { isRecord } from '@fixora/shared-types';

import type {
  Payment,
  ProviderCallIntent,
  ProviderEventDisposition,
  ProviderEventRepository,
} from '../../domain/aggregates/model.js';
import type { FactSource } from '../../domain/state-machines/common.js';
import { isHoldReplaced } from '../../domain/state-machines/payment-operations.js';
import {
  UNPAID_REFUND_ITEM_KINDS,
  UNTAKEN_ITEM_KINDS,
  type AdvanceRun,
  applyEstablished,
  applyFact,
  asksReconciliation,
  auditAppliedAnswer,
  compareWithApplied,
  openReconciliation,
  openUnlinkedItem,
} from './advance.js';
import { PROVIDER_WEBHOOK_ACTOR } from './actors.js';
import { isReplacedHoldRelease, tookNothing } from './capture-attempts.js';
import { isKnownGone } from './every-hold.js';
import { isStepRecorded } from './provider-record.js';
import { applyDisputeFact, lockDisputedPayment } from './dispute-facts.js';
import { readReleaseStanding } from './hold-release.js';
import { holdSubjectOf, makesHold } from './holds.js';
import type { PayoutRuntime } from './payout-commands.js';
import {
  applyPayoutFact,
  isPayoutFactSubject,
  lockPayoutRelease,
  lockRequestsOfReport,
  lockCompanyOfHeldReport,
  namedRequestToKeep,
  tellOfEveryPayout,
} from './payout-facts.js';
import { countFailedRefundAgain } from './refund-attempts.js';
import { openOwedItems } from './refund-owed-again.js';
import { paidRefundOf } from './refund-paid.js';
import { type CommerceRuntime, handOver } from './runtime.js';

/**
 * `ProcessProviderWebhook` (FIX-COM-004 Part 2, plan P2-D2 to P2-D9; ADR-0019 PC-5a, PC-7, PC-9):
 * Commerce's record of a verified payment webhook, run by the API's payments webhook route in the
 * webhook receipt's own transaction, after `readPaymentWebhook` turned the event into a provider fact
 * (FIX-COM-006 Part 1). It never opens a transaction and never calls a provider.
 *
 * In this order: the delivery is checked; an event already recorded changes nothing; the intent a
 * joined fact names is locked; the `provider_events` row is written (the fact's `occurredAt` as
 * `occurred_at`, the ordering field, P2-D9); then the fact is applied, held, kept or handed to a
 * person (the disposition); last, the fact Commerce keeps with the event is written once.
 *
 * - `HELD`: a fact joined to no call yet (PC-7: the common case of a webhook ahead of its call's
 *   completion, and a refund made on the provider's dashboard, which joins no Fixora ask); kept with
 *   the operation id the provider echoed; the sweep re-joins it (Part 3). No item now, but for the
 *   charge of a hold that Fixora asked for and never recorded (`tellOfChargedHold`).
 * - a dispute whose disputed charge is a recorded capture is applied to that payment and handed to
 *   a staff member (FIX-COM-002 Part 12, `dispute-facts.ts`; owner decision 2026-12-02, OD-W6-13).
 * - `KEPT`: a dispute whose charge no capture holds (G-COM-004-7), a call with no Commerce
 *   intent, and an intent already handed to a person whose item is still OPEN (its item holds); once
 *   a person resolved that item, a later fact opens an item of its own (FIX-COM-002 Part 2).
 * - on an OPEN intent: an unknown fact or one that settles a lost answer opens the intent's item
 *   (the intent stays open; PC-5a B: a person confirms through `ReconcilePayment`); every other fact
 *   is applied as the advance applies a call's answer (`applyEstablished`), source `PROVIDER_EVENT`.
 * - on an APPLIED intent: compared, never applied (review MAJOR-2): the same fact again changes
 *   nothing; anything else is a new item naming the event (PC-9: nothing picks one of the two).
 *
 * FIX-COM-002 Part 5 (G-COM-002-8): a payout fact joins the release's recorded call, not a payment
 * intent; with the payout runtime composed it is applied to its release (`payout-facts.ts`).
 *
 * A rule refusal becomes an item; a write conflict or a defect throws, so the receipt rolls back and
 * the provider delivers again (FIX-API-005 D7).
 */
export type ProviderWebhookOutcome =
  | { readonly kind: 'DUPLICATE' }
  | {
      readonly kind: 'RECORDED';
      readonly providerEventId: string;
      readonly disposition: ProviderEventDisposition;
      readonly reconciliationItemId: string | null;
    };

const RUN: AdvanceRun = Object.freeze({ actor: PROVIDER_WEBHOOK_ACTOR });

function checked(delivery: unknown): {
  readonly eventId: string;
  readonly provider: string;
  readonly fact: PaymentProviderFact;
  readonly occurredAt: Date;
} {
  if (!isRecord(delivery) || !isPaymentProviderFact(delivery.fact)) {
    throw new TypeError(
      'recordProviderWebhook: delivery must be { eventId, fact } with a fact the payments package minted from the verified event',
    );
  }
  const fact = delivery.fact;
  const origin = fact.origin;
  const occurredAt = fact.occurredAt;
  if (
    origin.kind !== 'PROVIDER_EVENT' ||
    origin.eventId !== delivery.eventId ||
    !origin.source.startsWith('payments.') ||
    occurredAt === null
  ) {
    throw new TypeError(
      "recordProviderWebhook: the fact must come from this delivery's verified event, with the provider's time",
    );
  }
  return {
    eventId: origin.eventId,
    provider: origin.source.slice('payments.'.length),
    fact,
    occurredAt,
  };
}

/** What one fact came to: the disposition, and the item it opened or joined. */
export interface Settled {
  readonly disposition: ProviderEventDisposition;
  readonly itemId: string | null;
}

const settled = (disposition: ProviderEventDisposition, itemId: string | null = null): Settled =>
  Object.freeze({ disposition, itemId });

/**
 * FIX-COM-004 Part 3 review B-1 (ADR-0019 PC-9): whether the call record already holds the call's
 * own final answer and the fact says otherwise. A fact joined by reference to a row the provider
 * answered (`SUCCEEDED` or `DECLINED`) is not news about an open call: when Commerce has not yet
 * applied that answer (the process stopped between the record and Commerce), applying the fact
 * would let a webhook overrule the call's answer. Compared: the outcome always; the provider's
 * reference and amount when both carry one. A row with no final answer (`PENDING`, in flight,
 * unknown) has nothing to contradict. Re-review MINOR-1: a call the provider answered it did not
 * process (`NOT_APPLIED`, retryable or not) contradicts a confirmation; a decline says nothing
 * against it.
 */
export async function contradictsRecordedAnswer(
  tx: Transaction,
  fact: PaymentProviderFact,
): Promise<boolean> {
  if (fact.ask.kind !== 'RECORDED') return false;
  const recorded = await readPaymentCall(tx, fact.ask.operationId);
  if (recorded === undefined) return false;
  if (recorded.status === 'NOT_APPLIED') return fact.outcome === 'CONFIRMED';
  if (recorded.status !== 'SUCCEEDED' && recorded.status !== 'DECLINED') return false;
  const own = recorded.fact;
  if (fact.outcome !== (recorded.status === 'SUCCEEDED' ? 'CONFIRMED' : 'DECLINED')) return true;
  if (own === null) return false;
  if (
    own.providerReference !== null &&
    fact.providerReference !== null &&
    own.providerReference !== fact.providerReference
  ) {
    return true;
  }
  return (
    own.amount !== null &&
    fact.amount !== null &&
    (own.amount.currency !== fact.amount.currency || !equals(own.amount, fact.amount))
  );
}

/**
 * The open intent: an item for a person, or the advance's application of the fact. `run` names the
 * actor: the recorder's, or the provider sweep's for a held fact it re-joined (FIX-COM-004 Part 3).
 * A fact that contradicts the call's own recorded answer is never applied (review B-1, PC-9): the
 * intent is handed to a person with a `PROVIDER_ANSWER_CONFLICT` item, and nothing moves.
 */
export async function onOpenIntent(
  runtime: CommerceRuntime,
  tx: Transaction,
  intent: ProviderCallIntent,
  fact: PaymentProviderFact,
  source: FactSource,
  providerEventId: string,
  run: AdvanceRun = RUN,
): Promise<Settled> {
  const about = { fact, actor: run.actor, providerEventId };
  if (fact.outcome === 'UNKNOWN' || fact.needsConfirmation) {
    const opened = await openReconciliation(
      runtime,
      tx,
      intent,
      fact.outcome === 'UNKNOWN' ? 'PROVIDER_OUTCOME_UNKNOWN' : 'CONFIRMATION_REQUIRED',
      { resolve: false, ...about },
    );
    return settled(
      'RECONCILIATION',
      opened.kind === 'RECONCILIATION' ? opened.reconciliationItemId : null,
    );
  }
  if (await contradictsRecordedAnswer(tx, fact)) {
    // G-COM-002-13: the item is about this report and the call's saved answer, so the answer is dealt
    // with here. Left unmarked, the sweep would open a second item after a person closed this one
    await markAnswerCompared(tx, intent.operationId);
    if (intent.reconciliationItemId !== null) {
      // re-review MINOR-2: the intent's item is about another cause (an unknown outcome, a call not
      // applied) and keeps its kind (G-COM-004-5); the intent is handed to that person (resolved,
      // no new link) and the conflict gets an item of its own naming the event, as for an intent
      // already with a person
      await openReconciliation(runtime, tx, intent, 'PROVIDER_ANSWER_CONFLICT', {
        resolve: true,
        ...about,
      });
      return settled(
        'RECONCILIATION',
        await openUnlinkedItem(runtime, tx, intent, 'PROVIDER_ANSWER_CONFLICT', about),
      );
    }
    const conflict = await openReconciliation(runtime, tx, intent, 'PROVIDER_ANSWER_CONFLICT', {
      resolve: true,
      ...about,
    });
    return settled(
      'RECONCILIATION',
      conflict.kind === 'RECONCILIATION' ? conflict.reconciliationItemId : null,
    );
  }
  const outcome = await applyEstablished(
    runtime,
    tx,
    intent,
    fact,
    { source },
    run,
    providerEventId,
  );
  switch (outcome.kind) {
    case 'APPLIED':
      // review MINOR-3: the intent's open item (an unknown outcome the sweep or a call opened) is
      // named on the kept fact, which records that this event settled it; the item stays OPEN for a
      // person to close (an item is resolved only by a person, OD-W6-25 A; G-COM-004-8)
      return settled('APPLIED', intent.reconciliationItemId);
    case 'ALREADY_APPLIED':
      return settled('ALREADY_APPLIED');
    case 'RECONCILIATION':
      return settled('RECONCILIATION', outcome.reconciliationItemId);
    default:
      throw new Error('recordProviderWebhook: an application answered neither applied nor an item');
  }
}

/**
 * Whether a kept report that a refund failed was stored before the newest read of the provider's record began, which
 * shows this very refund as paid: whoever recorded it knew more than the report. One received since is news.
 */
async function isFailureLookedAt(
  tx: Transaction,
  intent: ProviderCallIntent,
  fact: PaymentProviderFact,
  storedOrder: EventOrder,
): Promise<boolean> {
  if (intent.providerOperation !== 'refund' || fact.outcome !== 'DECLINED') return false;
  const read = await latestClosedCallRead(tx, intent.operationId);
  return (
    read !== undefined &&
    read.readOrder > storedOrder &&
    fact.providerReference !== null &&
    paidRefundOf(read)?.providerReference === fact.providerReference
  );
}

/**
 * The intent already applied (review MAJOR-2, lead ruling 2026-11-28): the fact is compared, never
 * applied. The same fact again (a confirmation or a decline) changes nothing; anything else goes to a
 * person as an item naming the event (PC-9: nothing picks one of the two).
 */
export async function onAppliedIntent(
  runtime: CommerceRuntime,
  tx: Transaction,
  intent: ProviderCallIntent,
  fact: PaymentProviderFact,
  source: FactSource,
  providerEventId: string,
  run: AdvanceRun = RUN,
  /** The order of a report that was kept until now. */
  storedOrder?: EventOrder,
): Promise<Settled> {
  if (storedOrder !== undefined && (await isFailureLookedAt(tx, intent, fact, storedOrder))) {
    return settled('ALREADY_APPLIED');
  }
  const compared = await compareWithApplied(runtime, tx, intent, fact, source, {
    actor: run.actor,
    providerEventId,
  });
  return compared === 'ALREADY_APPLIED'
    ? settled('ALREADY_APPLIED')
    : settled('RECONCILIATION', compared.itemId);
}

/**
 * G-COM-002-2: the provider confirms a hold after Fixora ended its payment because the request was not
 * taken or never sent. The homeowner may have a second hold by now, and the open item says that nothing
 * is held, so a person gets an item of its own. The hold is never recorded, so it is never charged.
 * The same for a new hold in place of an earlier one (ADR-0023 RH-11): it stays on the card beside the
 * hold that counts.
 */
const contradictsUntaken = (
  intent: ProviderCallIntent,
  kind: string | undefined,
  fact: PaymentProviderFact,
): boolean =>
  (intent.providerOperation === 'authorize' ||
    intent.providerOperation === 'replaceAuthorization') &&
  fact.outcome === 'CONFIRMED' &&
  // or two people confirmed that it took nothing, whatever its item was opened for
  ((kind !== undefined && UNTAKEN_ITEM_KINDS.has(kind)) || intent.notTakenByUserId !== null);

/**
 * G-COM-004-1 step 3 (ADR-0023 RH-9): the provider refused the request to free a hold, and later
 * reports that this very hold is gone, in full. The two do not disagree: the refusal says only that this
 * request did nothing. A hold that is gone never comes back, so the payment ends as freed; waiting for a
 * person would change nothing, and no command can settle it. The person's item stays open for them to
 * close.
 *
 * `undefined`, and the ordinary rules, for anything else: the provider said that the hold was charged,
 * the answer is unclear, a charge is reported or not ruled out, or the report is about another amount or
 * another hold.
 */
async function freedAfterRefusal(
  runtime: CommerceRuntime,
  tx: Transaction,
  intent: ProviderCallIntent,
  fact: PaymentProviderFact,
  providerEventId: string,
  run: AdvanceRun,
): Promise<Settled | undefined> {
  if (intent.providerOperation !== 'releaseAuthorization') return undefined;
  const replaced = isReplacedHoldRelease(intent);
  if (fact.outcome !== 'CONFIRMED' || fact.needsConfirmation) return undefined;
  if (fact.origin.kind !== 'PROVIDER_EVENT') return undefined;
  const call = await readPaymentCall(tx, intent.operationId);
  if (call?.status !== 'NOT_APPLIED' || call.retryable) return undefined;
  const payment = await runtime.payments.lockPayment(tx, intent.paymentId);
  if (payment === undefined) return undefined;
  if (!replaced && payment.state !== 'VOID_PENDING' && payment.state !== 'VOIDED') return undefined;
  if (!(await readReleaseStanding(runtime, tx, payment)).chargeRuledOut) return undefined;
  let applied;
  try {
    applied = await applyFact(runtime, tx, intent, fact, {
      source: { kind: 'PROVIDER_EVENT', providerEventId, eventId: fact.origin.eventId },
    });
  } catch (error) {
    if (asksReconciliation(error)) return undefined;
    throw error;
  }
  // the same news once more, or a replaced hold: its payment does not wait for it
  if (replaced || applied === 'ALREADY_APPLIED') return settled('ALREADY_APPLIED');
  if (applied === 'DIFFERS') throw new Error('freedAfterRefusal: an APPLY answered as a COMPARE');
  await handOver(runtime, tx, intent.command, applied.transitions, run.actor, applied.facts);
  await auditAppliedAnswer(runtime, tx, intent, payment, run.actor);
  return settled('APPLIED', intent.reconciliationItemId);
}

/** What a call can have answered itself when it made nothing. */
const TOOK_NOTHING: ReadonlySet<string> = new Set(['DECLINED', 'NOT_APPLIED']);

/**
 * The intent already handed to a person. While its item is OPEN the fact is kept with it (the person
 * sees it there). Once a person resolved that item (`ResolveReconciliationItem`, FIX-COM-002 Part 2,
 * review MAJOR-1) a later fact would reach nobody, so it opens an item of its own naming the event
 * (PC-9: nothing is applied; a person compares). A charge reported for a declined attempt does so at
 * once, because staff may be about to try that charge again (FIX-COM-005). So does a refund reported as
 * anything but declined after the provider declined it, and one marked failed counts again: staff may
 * have sent it again, or be about to. The same holds for a refund the provider did not take, or that
 * was never sent (G-COM-002-23).
 * So does a hold reported as made after the provider declined it: the homeowner may give another card
 * at once (G-COM-005-59).
 */
export async function onIntentWithPerson(
  runtime: CommerceRuntime,
  tx: Transaction,
  intent: ProviderCallIntent,
  fact: PaymentProviderFact,
  providerEventId: string,
  run: AdvanceRun = RUN,
): Promise<Settled> {
  const freed = await freedAfterRefusal(runtime, tx, intent, fact, providerEventId, run);
  if (freed !== undefined) return freed;
  const joined = async (itemId: string): Promise<Settled> =>
    settled('KEPT', await joinOpenItem(runtime, tx, intent.paymentId, itemId, providerEventId));
  const linked =
    intent.reconciliationItemId === null
      ? undefined
      : await runtime.reconciliation.loadReconciliationItem(tx, intent.reconciliationItemId);
  // FIX-COM-005 (plan R-12): a charge reported for an attempt recorded as declined, or as rejected
  // (G-COM-005-12 c), is not kept silently under the item that says so: it gets an item of its own
  const chargeAfterDecline =
    intent.providerOperation === 'capture' &&
    fact.outcome !== 'DECLINED' &&
    (linked?.kind === 'PROVIDER_DECLINED' ||
      (linked?.kind === 'PROVIDER_NOT_APPLIED' && (await tookNothing(tx, intent)) === 'REJECTED'));
  // G-COM-005-37: two people took the record back, so there may be no item that the request itself names
  const takenBack = intent.providerOperation === 'refund' && intent.notTakenAt !== null;
  const refundAfterDecline =
    intent.providerOperation === 'refund' &&
    fact.outcome !== 'DECLINED' &&
    (linked !== undefined || takenBack);
  if (refundAfterDecline && (await countFailedRefundAgain(runtime, tx, intent))) {
    await openOwedItems(runtime, tx, intent.paymentId, run.actor);
  }
  const untaken = contradictsUntaken(intent, linked?.kind, fact);
  // G-COM-005-44: a person confirmed that there is no such hold, and it is reported all the same. The same when the
  // call's own answer was that it took nothing, whatever the open item was opened for: the report says the opposite,
  // and that item alone stops neither the next hold nor the charge (G-COM-005-59)
  const heldAfterAll =
    makesHold(intent) &&
    fact.outcome === 'CONFIRMED' &&
    (linked?.status === 'RESOLVED' ||
      TOOK_NOTHING.has((await readPaymentCallStanding(tx, intent.operationId))?.ownAnswer ?? ''));
  if (refundAfterDecline || untaken || heldAfterAll) {
    // several reports of the same hold, or that disagree with the same decline, share one open item
    const shown = await runtime.reconciliation.findOpenItemOfOperation(
      tx,
      intent.operationId,
      'PROVIDER_ANSWER_CONFLICT',
    );
    if (shown !== undefined) return joined(shown);
  }
  if (
    linked?.status === 'OPEN' &&
    !untaken &&
    !heldAfterAll &&
    !chargeAfterDecline &&
    !(refundAfterDecline && UNPAID_REFUND_ITEM_KINDS.has(linked.kind))
  ) {
    return joined(linked.id);
  }
  // re-review MINOR: the same decline again (a later or retried event) disagrees with nothing; it is
  // kept with the resolved item rather than opened as a conflict
  if (fact.outcome === 'DECLINED' && linked?.kind === 'PROVIDER_DECLINED') {
    return settled('KEPT', linked.id);
  }
  if (await isKnownGone(runtime, tx, intent, fact)) return settled('ALREADY_APPLIED');
  // the same news once more, after two people settled that it took nothing: it agrees with them
  if (fact.outcome === 'DECLINED' && takenBack) return settled('KEPT', linked?.id ?? null);
  const itemId = await openUnlinkedItem(
    runtime,
    tx,
    intent,
    fact.outcome === 'UNKNOWN' ? 'PROVIDER_OUTCOME_UNKNOWN' : 'PROVIDER_ANSWER_CONFLICT',
    { actor: run.actor, fact, providerEventId },
  );
  return settled('RECONCILIATION', itemId);
}

/**
 * One more report shares this open item (G-COM-005-15). Whoever loaded the page before it has not seen it, so
 * their closing is refused (`VERSION_CONFLICT`) and they look again. The caller holds the request's lock; the
 * payment comes before the item, as in every command that closes one.
 */
async function joinOpenItem(
  runtime: CommerceRuntime,
  tx: Transaction,
  paymentId: string,
  itemId: string,
  providerEventId: string,
): Promise<string> {
  await runtime.payments.lockPayment(tx, paymentId);
  await runtime.reconciliation.reportJoinedItem(tx, itemId, providerEventId);
  return itemId;
}

/**
 * G-COM-005-15: a charge of a hold that Fixora never recorded, reported by the hold's reference alone,
 * joins no request. Fixora asked for that hold, so the payment is known: it gets one open item, at
 * once, instead of an item that names no payment a while later. Nothing moves. The same for a hold that
 * Fixora recorded, once its payment ended without a charge (G-COM-005-24), and for a dispute that names
 * the hold of an ended payment, because only a charge can be disputed; and for a hold that a new one took the
 * place of (ADR-0023 RH-14). The reports that name only the hold share the item; one that names a request opens or keeps the item of that request. `undefined`: no charge,
 * no such hold is known, or its payment goes on. The caller holds no payment's lock.
 */
async function tellOfChargedHold(
  runtime: CommerceRuntime,
  tx: Transaction,
  fact: PaymentProviderFact,
  event: { readonly id: string; readonly provider: string },
  run: AdvanceRun,
): Promise<string | undefined> {
  const disputed = fact.subject === 'DISPUTE';
  if (!disputed && fact.subject !== 'CAPTURE') return undefined;
  const providerReference = disputed
    ? (fact.dispute?.disputedReference ?? null)
    : fact.providerReference;
  if (fact.outcome === 'DECLINED' || providerReference === null) return undefined;
  const hold = { provider: event.provider, providerReference };
  const operationId =
    (await findCallOfAnswer(tx, { ...hold, operation: 'authorize' })) ??
    // ADR-0023 RH-14: a hold that took the place of an earlier one, by the same rule
    (await findCallOfAnswer(tx, { ...hold, operation: 'replaceAuthorization' })) ??
    (await runtime.providerEvents.findHoldRequestOfReference(tx, hold));
  if (operationId === undefined) return undefined;
  if (disputed && !(await mayMeetACharge(runtime, tx, operationId, providerReference))) {
    return undefined;
  }
  const intent = await runtime.intents.lockIntent(tx, operationId);
  if (intent === undefined) return undefined;
  const payment = await runtime.payments.lockPayment(tx, intent.paymentId);
  const goesOn = payment?.state !== 'AUTH_FAILED';
  // Fixora never charges a hold that another one counts in place of, so this is news also while the payment goes on
  const beside =
    payment !== undefined && (await isHoldBeside(runtime, tx, payment, intent, providerReference));
  if (goesOn && !beside && (disputed || intent.resolution === 'APPLIED')) return undefined;
  const kind = 'PROVIDER_ANSWER_CONFLICT';
  const open = await runtime.reconciliation.findOpenItemOfOperation(tx, operationId, kind);
  if (open !== undefined) return joinOpenItem(runtime, tx, intent.paymentId, open, event.id);
  return openUnlinkedItem(runtime, tx, intent, kind, {
    actor: run.actor,
    fact,
    providerEventId: event.id,
  });
}

/** A report that a refund failed whose record was taken back for exactly that (G-COM-005-42): nothing is left to do. */
export async function isSaidOfTakenOut(
  runtime: Pick<CommerceRuntime, 'providerEvents'>,
  tx: Transaction,
  {
    subject,
    outcome,
    providerReference,
  }: Pick<PaymentProviderFact, 'subject' | 'outcome' | 'providerReference'>,
  { provider }: { readonly provider: string },
): Promise<boolean> {
  if (subject !== 'REFUND' || outcome !== 'DECLINED' || providerReference === null) return false;
  const named = { provider, providerReference };
  return (await runtime.providerEvents.findFoundRefundOfReference(tx, named))?.isTakenOut === true;
}

/** A report that a hold is gone, once two people settled its request with exactly that (G-COM-005-46): nothing is left. */
export async function isSaidOfKnownGone(
  runtime: Pick<CommerceRuntime, 'intents' | 'providerEvents'>,
  tx: Transaction,
  fact: PaymentProviderFact,
  { provider }: { readonly provider: string },
): Promise<boolean> {
  const { providerReference } = fact;
  if (providerReference === null) return false;
  const operationId =
    heldOperationIdOf(fact) ??
    (await runtime.providerEvents.findHoldRequestOfReference(tx, { provider, providerReference }));
  if (operationId === undefined) return false;
  const intent = await runtime.intents.loadIntent(tx, operationId);
  return isKnownGone(runtime, tx, intent, fact);
}

/**
 * A refund that two people recorded without a request of Fixora, and that the provider reports as failed; or one
 * whose record was taken back for that, and that it reports as anything else since (G-COM-005-42): the
 * payment is known, so it gets an item at once, under the request that was asked about when the refund was found.
 * Nothing moves. The caller holds no payment's lock.
 */
async function tellOfFoundRefund(
  runtime: CommerceRuntime,
  tx: Transaction,
  { subject, outcome, providerReference }: PaymentProviderFact,
  event: { readonly id: string; readonly provider: string },
  run: AdvanceRun,
): Promise<string | undefined> {
  if (subject !== 'REFUND' || providerReference === null) return undefined;
  const load = () =>
    runtime.providerEvents.findFoundRefundOfReference(tx, {
      provider: event.provider,
      providerReference,
    });
  const recorded = await load();
  if (recorded === undefined || (outcome !== 'DECLINED' && !recorded.isTakenOut)) return undefined;
  const intent = await runtime.intents.lockIntent(tx, recorded.operationId);
  if (intent === undefined) return undefined;
  await runtime.payments.lockPayment(tx, intent.paymentId);
  // asked under the locks: its record may just have been taken back, and that it failed is no news then
  if (outcome === 'DECLINED' && (await load())?.isTakenOut === true) return undefined;
  const kind = 'PROVIDER_ANSWER_CONFLICT';
  const { reconciliation } = runtime;
  const open = await reconciliation.findOpenItemOfOperation(tx, intent.operationId, kind);
  if (open !== undefined) return joinOpenItem(runtime, tx, intent.paymentId, open, event.id);
  // no amount to compare: the request is not the one that was reported
  return openUnlinkedItem(runtime, tx, intent, kind, {
    actor: run.actor,
    providerEventId: event.id,
  });
}

/**
 * PH-9 for a new hold in place of an earlier one: a person confirmed that there is none, and a report that names
 * only the hold tells of it all the same. It joins no request, but the answer to one named that hold, so the
 * payment is known and gets its item, as after a report that names the request. The caller holds no payment's lock.
 */
async function tellOfNewHoldAfterAll(
  runtime: CommerceRuntime,
  tx: Transaction,
  fact: PaymentProviderFact,
  event: { readonly id: string; readonly provider: string },
  run: AdvanceRun,
): Promise<string | undefined> {
  const { subject, outcome, providerReference } = fact;
  if (subject !== 'AUTHORIZATION' || outcome !== 'CONFIRMED' || providerReference === null) {
    return undefined;
  }
  const operationId = await findCallOfAnswer(tx, {
    provider: event.provider,
    providerReference,
    operation: 'replaceAuthorization',
  });
  if (operationId === undefined) return undefined;
  const intent = await runtime.intents.lockIntent(tx, operationId);
  if (intent?.resolution !== 'RECONCILIATION') return undefined;
  await runtime.payments.lockPayment(tx, intent.paymentId);
  return (await onIntentWithPerson(runtime, tx, intent, fact, event.id, run)).itemId ?? undefined;
}

/** The item of a report that joins no request, when its payment is known all the same. */
export const tellOfKnownPayment = async (
  runtime: CommerceRuntime,
  tx: Transaction,
  fact: PaymentProviderFact,
  event: { readonly id: string; readonly provider: string },
  run: AdvanceRun = RUN,
): Promise<string | undefined> =>
  (await tellOfChargedHold(runtime, tx, fact, event, run)) ??
  (await tellOfNewHoldAfterAll(runtime, tx, fact, event, run)) ??
  (await tellOfFoundRefund(runtime, tx, fact, event, run));

/**
 * Whether this hold is not the one that counts: a new one took its place, another one was charged, or the ended
 * request for a new hold made it for another amount than asked, so it was never recorded (ADR-0023 RH-14).
 */
async function isHoldBeside(
  runtime: CommerceRuntime,
  tx: Transaction,
  payment: Payment,
  intent: ProviderCallIntent,
  reference: string,
): Promise<boolean> {
  const authorizations = await runtime.payments.listAuthorizations(tx, payment.id);
  // a raise keeps the reference: the last row of the hold stands for it
  const row = [...authorizations]
    .sort((a, b) => a.sequenceNumber - b.sequenceNumber)
    .filter((a) => a.providerReference === reference)
    .at(-1);
  if (row === undefined) {
    return (
      intent.providerOperation === 'replaceAuthorization' && intent.resolution === 'RECONCILIATION'
    );
  }
  const [charge] = await runtime.payments.listCaptures(tx, payment.id);
  return isHoldReplaced(authorizations, row.id, charge?.providerReference ?? null);
}

/**
 * Whether a dispute of this hold locks its payment: an ended one, or one where another hold counts, which get an
 * item, and one whose hold can be charged, so the claim of a charge sees the dispute or was committed before it
 * (G-COM-005-24). Every other dispute is joined by its charge and waits for nothing. Read without a lock.
 */
async function mayMeetACharge(
  runtime: CommerceRuntime,
  tx: Transaction,
  operationId: string,
  reference: string,
): Promise<boolean> {
  const intent = await runtime.intents.loadIntent(tx, operationId);
  if (intent === undefined) return false;
  const payment = await runtime.payments.loadPayment(tx, intent.paymentId);
  if (payment === undefined) return false;
  const { state } = payment;
  if (state === 'AUTH_FAILED' || state === 'AUTHORIZED' || state === 'CAPTURE_PENDING') return true;
  return isHoldBeside(runtime, tx, payment, intent, reference);
}

export async function recordProviderWebhook(
  runtime: CommerceRuntime,
  events: ProviderEventRepository,
  tx: Transaction,
  delivery: PaymentWebhookFact,
  /** FIX-COM-002 Part 5 (G-COM-002-8): composed, a payout fact is applied to its release. */
  payouts?: PayoutRuntime,
): Promise<ProviderWebhookOutcome> {
  const { eventId, provider, fact, occurredAt } = checked(delivery);
  // the events, the audit rows and the items carry a correlation: the route's, or a fresh one
  const { named, payoutAccount } = delivery;
  const run = () =>
    record(
      runtime,
      events,
      tx,
      { eventId, provider, fact, occurredAt, named, payoutAccount },
      payouts,
    );
  if (getContext() !== undefined) return run();
  return runWithContext({ correlation_id: runtime.newId() }, run);
}

/**
 * A report names a decided request for a hold, and another hold than its recorded answer, so it joins no call and
 * nobody would be told (G-COM-005-15; since G-COM-005-60 whatever the answer was). That hold may stand on the
 * homeowner's card, so a person looks, as for a report of the answered one: until two people closed this item no
 * other hold is asked for and nothing is charged. Reports share the open item. The caller holds the locks of both.
 */
async function tellOfOtherHold(
  runtime: CommerceRuntime,
  tx: Transaction,
  operationId: string,
  fact: PaymentProviderFact,
  providerEventId: string,
): Promise<string | null> {
  if (fact.outcome === 'DECLINED') return null;
  const intent = await runtime.intents.loadIntent(tx, operationId);
  if (intent === undefined || !makesHold(intent) || intent.resolution === null) return null;
  if (fact.subject !== 'AUTHORIZATION' && fact.subject !== holdSubjectOf(intent)) return null;
  if (await isKnownGone(runtime, tx, intent, fact)) return null;
  const kind = 'PROVIDER_ANSWER_CONFLICT';
  const open = await runtime.reconciliation.findOpenItemOfOperation(tx, operationId, kind);
  if (open !== undefined) return joinOpenItem(runtime, tx, intent.paymentId, open, providerEventId);
  return openUnlinkedItem(runtime, tx, intent, kind, { actor: RUN.actor, fact, providerEventId });
}

/**
 * The request of a held report that names only the provider's refund: an earlier report joined the two,
 * or the call's own answer named that refund. The same two places `referencesOfCall` and the reads of
 * the reports look in, so the claim sees this report or comes before it.
 */
async function requestOfHeldRefund(
  runtime: CommerceRuntime,
  tx: Transaction,
  provider: string,
  { ask, subject, providerReference }: PaymentProviderFact,
): Promise<string | null> {
  if (ask.kind !== 'HELD' || subject !== 'REFUND' || providerReference === null) return null;
  const input = { provider, providerReference };
  return (
    (await runtime.providerEvents.findRefundRequestOfReference(tx, input)) ??
    (await findCallOfAnswer(tx, { ...input, operation: 'refund' })) ??
    null
  );
}

async function record(
  runtime: CommerceRuntime,
  events: ProviderEventRepository,
  tx: Transaction,
  input: {
    readonly eventId: string;
    readonly provider: string;
    readonly fact: PaymentProviderFact;
    readonly occurredAt: Date;
    readonly named: NamedPayoutRequest | null;
    readonly payoutAccount: string | null;
  },
  payouts: PayoutRuntime | undefined,
): Promise<ProviderWebhookOutcome> {
  const { eventId, provider, fact, occurredAt } = input;
  // the receipt deduplicates by the provider's event id first; this is the domain's own guard
  if ((await events.loadProviderEvent(tx, provider, eventId)) !== undefined) {
    return Object.freeze({ kind: 'DUPLICATE' });
  }
  // G-COM-005-7: before any other lock; a payout about to be sent sees this report, or was claimed before it
  if (fact.subject === 'DISPUTE') await runtime.reconciliation.lockDisputeReports(tx, 'REPORT');
  const ask = fact.ask;
  const intent =
    ask.kind === 'RECORDED' ? await runtime.intents.lockIntent(tx, ask.operationId) : undefined;
  // G-COM-005-3: the payment is locked before the event is inserted. That insert takes a shared lock
  // on the payment through its foreign key and the save needs the stronger one, so two reports about
  // two calls of one payment would each wait for the other. The order is every path's: the call's
  // record, then the payment. A payout report saves no payment, so its shared lock is enough
  if (intent !== undefined) await runtime.payments.lockPayment(tx, intent.paymentId);
  // G-COM-002-23: a refund about to be sent looks for this report under the payment's lock, also when
  // the report joins no call yet and only names the request, or a refund an earlier report named
  const named = ask.kind === 'HELD' ? heldOperationIdOf(fact) : null;
  const about = named ?? (await requestOfHeldRefund(runtime, tx, provider, fact));
  if (about !== null) {
    const known = await runtime.intents.loadIntent(tx, about);
    // the request before its payment, as everywhere: an item about another hold may be opened below
    const held =
      known !== undefined && makesHold(known) ? await runtime.intents.lockIntent(tx, about) : known;
    if (held !== undefined) await runtime.payments.lockPayment(tx, held.paymentId);
  }
  // G-COM-002-20: before the event is inserted, as every lock of a request is; the oldest first, so before
  // the one that the report joins
  if (payouts !== undefined && intent === undefined) {
    await lockRequestsOfReport(payouts, tx, provider, fact, input.named?.request ?? null);
  }
  // FIX-COM-002 Part 5 (G-COM-002-8): a payout fact joins the release's recorded call, not a
  // payment intent; its release intent is locked as a payment intent is
  const release =
    intent === undefined &&
    ask.kind === 'RECORDED' &&
    payouts !== undefined &&
    isPayoutFactSubject(fact.subject)
      ? await lockPayoutRelease(payouts, tx, ask.operationId)
      : undefined;
  // part 3: after the requests, as the claim of a send takes the two
  const payeeProviderReferenceId =
    payouts === undefined
      ? null
      : await lockCompanyOfHeldReport(payouts, tx, provider, fact, input.payoutAccount);
  const namedRequest = await namedRequestToKeep(payouts, tx, provider, input.named, named);
  // FIX-COM-002 Part 12: a dispute joins no ask; its payment is the one whose capture it disputes
  const disputedPaymentId =
    intent === undefined && release === undefined && ask.kind !== 'HELD'
      ? await lockDisputedPayment(runtime, tx, provider, fact)
      : undefined;
  const event = await events.recordProviderEvent(tx, {
    id: runtime.newId(),
    provider,
    providerEventId: eventId,
    eventKind: `${fact.subject}_${fact.outcome}`,
    providerObjectReference: fact.providerReference,
    paymentId: intent?.paymentId ?? release?.payout.paymentId ?? disputedPaymentId ?? null,
    occurredAt,
    receivedAt: runtime.clock(),
  });
  const source: FactSource = { kind: 'PROVIDER_EVENT', providerEventId: event.id, eventId };
  let outcome: Settled;
  if (ask.kind === 'HELD') {
    // one that names a request has that request and its payment locked already; the sweep looks at it
    const told =
      named === null
        ? await tellOfKnownPayment(runtime, tx, fact, { id: event.id, provider })
        : await tellOfOtherHold(runtime, tx, named, fact, event.id);
    outcome = settled('HELD', told ?? null);
  } else if (release !== undefined && payouts !== undefined) {
    outcome = await applyPayoutFact(payouts, tx, release, fact, {
      source,
      providerEventId: event.id,
      actor: RUN.actor,
      contradicts: () => contradictsRecordedAnswer(tx, fact),
    });
    await tellOfEveryPayout(payouts, tx, {
      provider,
      fact,
      namedRequest,
      providerEventId: event.id,
      actor: RUN.actor,
      applied: release.payout,
    });
  } else if (disputedPaymentId !== undefined) {
    outcome = await applyDisputeFact(runtime, tx, disputedPaymentId, fact, {
      source,
      providerEventId: event.id,
      receivedAt: event.createdAt,
      actor: RUN.actor,
    });
  } else if (intent === undefined) {
    // a dispute whose charge no capture holds, or a call Commerce never asked for (no intent under
    // its operation id). A dispute may name the hold of an ended payment (G-COM-005-24)
    outcome = settled(
      'KEPT',
      (await tellOfKnownPayment(runtime, tx, fact, { id: event.id, provider })) ?? null,
    );
  } else if (await isStepRecorded(runtime, tx, intent)) {
    outcome = await onAppliedIntent(runtime, tx, intent, fact, source, event.id);
  } else if (intent.resolution === 'RECONCILIATION') {
    outcome = await onIntentWithPerson(runtime, tx, intent, fact, event.id);
  } else {
    outcome = await onOpenIntent(runtime, tx, intent, fact, source, event.id);
  }
  await events.recordProviderEventFact(tx, {
    providerEventId: event.id,
    subject: fact.subject,
    outcome: fact.outcome,
    amount: fact.amount,
    echoedOperationId: named,
    namedRequest,
    payeeProviderReferenceId,
    ask:
      ask.kind === 'RECORDED'
        ? {
            kind: 'RECORDED',
            operationId: ask.operationId,
            // FIX-COM-004 Part 3 (P3-D3): what the webhook carried, so the sweep can match it again
            echoed: ask.joinedBy === 'OPERATION_ID',
          }
        : { kind: ask.kind },
    dispute: fact.dispute ?? null,
    needsConfirmation: fact.needsConfirmation,
    disposition: outcome.disposition,
    reconciliationItemId: outcome.itemId,
    recordedAt: runtime.clock(),
  });
  return Object.freeze({
    kind: 'RECORDED',
    providerEventId: event.id,
    disposition: outcome.disposition,
    reconciliationItemId: outcome.itemId,
  });
}
