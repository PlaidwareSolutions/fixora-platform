import type { Transaction } from '@fixora/platform-database';
import { money } from '@fixora/money';
import type { PaymentDisputeStage, PaymentProviderFact } from '@fixora/platform-payments';

import type { DisputeReport, Payment } from '../../domain/aggregates/model.js';
import type { FactSource } from '../../domain/state-machines/common.js';
import {
  agreesWithWin,
  checkStands,
  shownOpenAfterWin,
} from '../../domain/state-machines/dispute-result.js';
import { openDispute, resolveDispute } from '../../domain/state-machines/payment-operations.js';
import type { DisputeOutcome } from '../../domain/value-objects/vocabulary.js';
import type { CommerceEventActor } from '../ports/ports.js';
import { type ReconciliationKind, asksReconciliation, isWriteConflict } from './advance.js';
import { type CommerceRuntime, handOver } from './runtime.js';

/**
 * FIX-COM-002 Part 12 (owner decision 2026-12-02, OD-W6-13; plan P12-D1 to P12-D8; G-COM-004-7;
 * ADR-0019 PC-7, PC-9; ADR-0021 SC-3 item 6, SC-11): a dispute the provider reports is recorded on
 * its payment and handed to a staff member. It runs in the webhook receipt's transaction with the
 * verified fact, and never calls a provider: Fixora submits nothing to a dispute.
 *
 * The payment is the one whose capture holds the disputed charge's reference. Then:
 *
 * - the first report of a dispute (whatever its stage) runs `openDispute`: the `CAPTURED` payment is
 *   `DISPUTED`, the dispute is recorded, `DISPUTE_OPENED` is published and one `DISPUTE_OPENED` item
 *   is opened for a staff member;
 * - a closing report runs `resolveDispute` and records the provider's outcome (`WON`, `LOST`,
 *   `OTHER`) on the dispute: `DISPUTE_RESOLVED` is published and one `DISPUTE_CLOSED` item is
 *   opened. The payment stays `DISPUTED` (no arrow leaves it; FIX-COM-003);
 * - any other report about a recorded dispute is kept with the payment and changes nothing. When it
 *   shows the dispute open at or after the time the homeowner lost, the payout stays refused for good
 *   (amendment of 2026-12-24, statement 2c), so one `PROVIDER_FACT_REFUSED` item tells a person. The
 *   same item is opened with the closing when such a report came first, and by the report that ends
 *   what a staff check allowed (G-COM-005-5);
 * - one more dispute of a payment already `DISPUTED` is recorded beside the first (G-COM-005-5): the
 *   payment keeps its state, and the new dispute has its own events and items;
 * - of a charge that two people took into the record, one is recorded after a part refund too (G-COM-005-16);
 * - what the rules refuse (the payment is neither `CAPTURED` nor `DISPUTED`, the amount exceeds the
 *   capture, another outcome for a resolved dispute, a fact that needs a person) opens one `PROVIDER_FACT_REFUSED` item, and nothing moves.
 *
 * A staff member handles each case at the provider and closes its item with
 * `ResolveReconciliationItem` and a reason. A write conflict or a defect throws, so the receipt rolls
 * back and the provider delivers again.
 */
export interface DisputeFactContext {
  readonly source: FactSource;
  /** Commerce's id of the recorded provider event. */
  readonly providerEventId: string;
  /** Fixora's time (database clock) when the report was received. */
  readonly receivedAt: Date;
  readonly actor: CommerceEventActor;
}

export interface DisputeFactSettled {
  readonly disposition: 'APPLIED' | 'ALREADY_APPLIED' | 'KEPT' | 'RECONCILIATION';
  readonly itemId: string | null;
}

const OUTCOME_OF_STAGE: Readonly<Partial<Record<PaymentDisputeStage, DisputeOutcome>>> =
  Object.freeze({ CLOSED_WON: 'WON', CLOSED_LOST: 'LOST', CLOSED_OTHER: 'OTHER' });

const settled = (
  disposition: DisputeFactSettled['disposition'],
  itemId: string | null = null,
): DisputeFactSettled => Object.freeze({ disposition, itemId });

/**
 * The payment a dispute fact is about: the one whose capture is the disputed charge, else the one the
 * named dispute is recorded for. Its row is
 * locked `FOR UPDATE` here, before the provider event is inserted (G-COM-005-3): that insert takes a
 * shared lock on the payment through its foreign key, and the save needs the stronger one, so two
 * reports at once would each wait for the other. The order is the one every path keeps (a call's
 * intent, then the payment); a dispute has no intent and takes none afterwards.
 */
export async function lockDisputedPayment(
  runtime: CommerceRuntime,
  tx: Transaction,
  provider: string,
  fact: PaymentProviderFact,
): Promise<string | undefined> {
  if (fact.subject !== 'DISPUTE') return undefined;
  const disputed = fact.dispute?.disputedReference ?? null;
  const byCharge =
    disputed === null
      ? undefined
      : await runtime.payments.lockPaymentOfCapture(tx, provider, disputed);
  // G-COM-005-8: a report that names no charge, or one no capture holds, is still about the payment
  // when it names a dispute recorded for it
  if (byCharge !== undefined || fact.providerReference === null) return byCharge;
  return runtime.payments.lockPaymentOfDispute(tx, provider, fact.providerReference);
}

async function openItem(
  runtime: CommerceRuntime,
  tx: Transaction,
  payment: Payment,
  kind: ReconciliationKind,
  context: Pick<DisputeFactContext, 'providerEventId'>,
): Promise<string> {
  const item = await runtime.reconciliation.createReconciliationItem(tx, {
    id: runtime.newId(),
    kind,
    paymentId: payment.id,
    providerEventId: context.providerEventId,
    // nothing is compared: the disputed amount is on the dispute, the item names the event
    difference: money(0n, payment.currency),
    detectedAt: runtime.clock(),
  });
  return item.id;
}

/**
 * G-COM-005-2: a kept report the sweep cannot apply (its receipt is gone, or it failed too often),
 * handed to a person as one item of the payment it disputes, of a kind of its own: the dispute may be
 * real, so it is closed only after a check at the provider. Nothing moves. The payout stays refused
 * until a staff member closes the item with a reason.
 */
export async function handDisputeToPerson(
  runtime: CommerceRuntime,
  tx: Transaction,
  paymentId: string,
  context: Pick<DisputeFactContext, 'providerEventId' | 'actor'>,
): Promise<string> {
  const payment = await runtime.payments.loadPayment(tx, paymentId);
  if (payment === undefined) throw new Error('handDisputeToPerson: the capture names no payment');
  const itemId = await openItem(runtime, tx, payment, 'DISPUTE_NOT_RECORDED', context);
  await handOver(runtime, tx, 'OpenDispute', [], context.actor, [
    { kind: 'RECONCILIATION_ITEM_OPENED', reconciliationItemId: itemId },
  ]);
  return itemId;
}

async function audit(
  runtime: CommerceRuntime,
  tx: Transaction,
  action: 'payment.dispute.open' | 'payment.dispute.resolve',
  before: Payment,
  after: Payment,
  extra: Readonly<Record<string, string>>,
  context: DisputeFactContext,
): Promise<void> {
  await runtime.audit(tx, {
    actor: { type: context.actor.type, id: context.actor.id },
    action,
    resource: { type: 'payment', id: before.id },
    before: { state: before.state, version: before.version },
    after: { state: after.state, version: after.version, ...extra },
  });
}

export async function applyDisputeFact(
  runtime: CommerceRuntime,
  tx: Transaction,
  paymentId: string,
  fact: PaymentProviderFact,
  context: DisputeFactContext,
): Promise<DisputeFactSettled> {
  if (fact.subject !== 'DISPUTE')
    throw new TypeError('applyDisputeFact: not a fact about a dispute');
  const loaded = await runtime.payments.loadPayment(tx, paymentId);
  if (loaded === undefined) throw new Error('applyDisputeFact: the capture names no payment');
  let payment = loaded;
  const tellPerson = async () =>
    handedOver(await openItem(runtime, tx, payment, 'PROVIDER_FACT_REFUSED', context));
  const refused = async () => settled('RECONCILIATION', await tellPerson());
  // the sweep's list holds the report being judged, the receipt's does not yet
  const otherReports = async () =>
    (await runtime.providerEvents.listDisputeReports(tx, payment.id)).filter(
      (r) => r.id !== context.providerEventId,
    );
  const handedOver = async (itemId: string) => {
    await handOver(runtime, tx, 'OpenDispute', [], context.actor, [
      { kind: 'RECONCILIATION_ITEM_OPENED', reconciliationItemId: itemId },
    ]);
    return itemId;
  };
  const reference = fact.providerReference;
  const stage = fact.dispute?.stage;
  // a report that names no dispute or no amount is never applied; the rules refuse the rest
  if (reference === null || fact.amount === null || stage === undefined) return refused();
  const evidence = { evidence: fact, source: context.source };
  const outcome = OUTCOME_OF_STAGE[stage];
  const thisReport = { stage, occurredAt: fact.occurredAt ?? runtime.clock() };

  /**
   * Whether this report refuses a payout that could go. After a staff check, only what the check allowed
   * can be taken away, so it is whether the check stood without this report and does not with it.
   * Without one, whether the report contradicts the win, or its own closing makes an earlier report
   * contradict it.
   */
  const refusesPayout = async (): Promise<boolean> => {
    const others = await otherReports();
    const check = await runtime.providerEvents.latestDisputeCheck(tx, payment.id);
    if (check !== null) {
      const judged: DisputeReport = {
        ...thisReport,
        id: context.providerEventId,
        providerReference: reference,
        amount: null,
        recorded: true,
        confirmed: true,
        itemOpen: false,
        receivedAt: context.receivedAt,
      };
      return checkStands(check, others) && !checkStands(check, [...others, judged]);
    }
    // of this dispute only: another dispute's win says nothing about it. Only reports already dealt
    // with: of two that contradict, the second one tells a person, once
    const known = others.filter((r) => r.recorded && r.providerReference === reference);
    if (agreesWithWin(stage)) {
      return shownOpenAfterWin(known, [...known, thisReport]) && !shownOpenAfterWin(known, known);
    }
    return shownOpenAfterWin([thisReport], known);
  };

  let disputes = await runtime.payments.listDisputes(tx, payment.id);
  let dispute = disputes.find((d) => d.providerReference === reference);
  let openedItemId: string | null = null;
  if (dispute === undefined) {
    let opened;
    try {
      opened = openDispute(payment, {
        captures: await runtime.payments.listCaptures(tx, payment.id),
        disputes,
        amount: fact.amount,
        providerReference: reference,
        fact: evidence,
        appliedAt: runtime.clock(),
        recordedCharge: (await runtime.keptHolds.recordedChargeJob(tx, payment.id)) !== null,
      });
    } catch (error) {
      if (isWriteConflict(error)) throw error;
      if (asksReconciliation(error)) return refused();
      throw error;
    }
    if (opened.outcome === 'ALREADY_APPLIED') return settled('ALREADY_APPLIED');
    const saved = await runtime.payments.savePayment(tx, opened.change);
    const recorded = await runtime.payments.openDispute(tx, payment.id, saved.version, {
      id: runtime.newId(),
      ...opened.dispute,
    });
    openedItemId = await openItem(runtime, tx, payment, 'DISPUTE_OPENED', context);
    await handOver(runtime, tx, 'OpenDispute', opened.transitions, context.actor, [
      { kind: 'DISPUTE_OPENED', paymentId: payment.id, disputeId: recorded.dispute.id },
      { kind: 'RECONCILIATION_ITEM_OPENED', reconciliationItemId: openedItemId },
    ]);
    const after = await runtime.payments.loadPayment(tx, payment.id);
    if (after === undefined) throw new Error('applyDisputeFact: the payment vanished');
    await audit(
      runtime,
      tx,
      'payment.dispute.open',
      payment,
      after,
      { dispute_id: recorded.dispute.id },
      context,
    );
    payment = after;
    dispute = recorded.dispute;
    disputes = [...disputes, dispute];
  }
  // a report that closes nothing: the dispute it opened, or kept with the recorded one
  if (outcome === undefined) {
    if (openedItemId !== null) return settled('APPLIED', openedItemId);
    return settled('KEPT', (await refusesPayout()) ? await tellPerson() : null);
  }

  let resolved;
  try {
    resolved = resolveDispute(payment, {
      disputes,
      disputeId: dispute.id,
      fact: evidence,
      appliedAt: runtime.clock(),
    });
  } catch (error) {
    if (isWriteConflict(error)) throw error;
    if (asksReconciliation(error)) return refused();
    throw error;
  }
  if (resolved.outcome === 'ALREADY_APPLIED') {
    // the same closing again changes nothing; another outcome for a resolved dispute is a person's
    if (dispute.outcome !== outcome) return refused();
    return settled('ALREADY_APPLIED', (await refusesPayout()) ? await tellPerson() : null);
  }
  const saved = await runtime.payments.savePayment(tx, resolved.change);
  const closed = await runtime.payments.resolveDispute(tx, payment.id, saved.version, {
    ...resolved.resolution,
    outcome,
  });
  const itemId = await openItem(runtime, tx, payment, 'DISPUTE_CLOSED', context);
  await handOver(runtime, tx, 'ResolveDispute', resolved.transitions, context.actor, [
    { kind: 'DISPUTE_RESOLVED', paymentId: payment.id, disputeId: closed.dispute.id },
    { kind: 'RECONCILIATION_ITEM_OPENED', reconciliationItemId: itemId },
  ]);
  // the item of a win does not say that the payout stays refused
  if (outcome === 'WON' && (await refusesPayout())) await tellPerson();
  const after = await runtime.payments.loadPayment(tx, payment.id);
  if (after === undefined) throw new Error('applyDisputeFact: the payment vanished');
  await audit(
    runtime,
    tx,
    'payment.dispute.resolve',
    payment,
    after,
    { dispute_id: closed.dispute.id, outcome },
    context,
  );
  return settled('APPLIED', itemId);
}
