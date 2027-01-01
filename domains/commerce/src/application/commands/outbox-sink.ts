import { compare, sum, toWire } from '@fixora/money';
import type { Transaction } from '@fixora/platform-database';

import {
  COMMERCE_PRODUCER,
  type CommerceEventIdentity,
  PAYEE_SETUP_REQUESTED,
  type PayeeSetupRequestedPayloadV1,
  PAYMENT_AUTHORIZATION_FAILED,
  PAYMENT_AUTHORIZATION_VOIDED,
  PAYMENT_AUTHORIZED,
  PAYMENT_CAPTURED,
  PAYMENT_CAPTURE_FAILED,
  PAYMENT_CREATED,
  PAYOUT_ELIGIBLE,
  PAYOUT_FAILED,
  PAYOUT_PAID,
  DISPUTE_OPENED,
  DISPUTE_RESOLVED,
  type DisputeOpenedPayloadV1,
  type DisputeResolvedPayloadV1,
  PAYOUT_HELD,
  PAYOUT_RELEASED,
  type PaymentAuthorizationFailedPayloadV1,
  type PaymentAuthorizationVoidedPayloadV1,
  type PayoutEventPayloadV1,
  type PaymentAuthorizedPayloadV1,
  type PaymentCaptureFailedPayloadV1,
  type PaymentCapturedPayloadV1,
  type PaymentCreatedPayloadV1,
  RECONCILIATION_EXCEPTION_CREATED,
  REFUND_COMPLETED,
  REFUND_REQUESTED,
  type ReconciliationExceptionCreatedPayloadV2,
  type RefundCompletedPayloadV1,
  type RefundRequestedPayloadV1,
} from '../../contracts/events.js';
import type {
  Payment,
  PaymentRepository,
  PayoutRepository,
  ReconciliationRepository,
} from '../../domain/aggregates/model.js';
import { refundedAmount } from '../../domain/state-machines/payment-operations.js';
import type { TransitionRecord } from '../../domain/state-machines/common.js';
import { capturedAmount, latestHold } from '../../domain/state-machines/payment-operations.js';
import type {
  CommerceEventActor,
  CommerceFact,
  CommerceOutbox,
  CommerceOutboxEventInput,
  TransitionContext,
  TransitionSink,
} from '../ports/ports.js';

/**
 * The transactional outbox writer of FIX-COM-004 Part 1 (plan D-2 to D-4, section 4). It replaces
 * the pending sink of FIX-COM-002 (D-22). For every transition record and every fact a change hands
 * over, it reads the saved rows inside the caller's transaction (the `commerce` schema only, through
 * this domain's own repositories) and appends the event they announce in that same transaction, so a
 * rolled-back change writes no event and a failing append rolls the change back (never caught here).
 *
 * `EVENT_OF_RECORD` is the one table from a record to its event. `NO_EVENT`: section 9 names no
 * event for it, and none is invented. `BY_FACT`: the event is announced by the fact of the same call,
 * which carries the child's id; the record without it is a `TypeError`. `PART_2`: the event is not
 * registered yet (FIX-COM-004 Part 2), so the move is refused rather than left unpublished. A record
 * the table does not list is a `TypeError` as well.
 */

export const NO_EVENT = 'NO_EVENT';
export const BY_FACT = 'BY_FACT';
export const PART_2 = 'PART_2';

type RecordEntry =
  | typeof NO_EVENT
  | typeof PART_2
  | { readonly by: typeof BY_FACT; readonly fact: CommerceFact['kind'] }
  | CommerceEventIdentity;

export const EVENT_OF_RECORD: Readonly<Record<string, RecordEntry>> = Object.freeze({
  // a pending ask is no fact of the provider's; section 9 names no event for it
  'Payment:requestAuthorization': NO_EVENT,
  'Payment:requestCapture': NO_EVENT,
  'Payment:confirmAuthorization': Object.freeze({
    by: BY_FACT,
    fact: 'AUTHORIZATION_CONFIRMED' as const,
  }),
  'Payment:failAuthorization': PAYMENT_AUTHORIZATION_FAILED,
  // G-COM-002-2: the provider was not reached or did not take the request. Nobody declined the card, so
  // no PAYMENT_AUTHORIZATION_FAILED (a fraud signal); the reconciliation item announces it to a person
  'Payment:endUntakenAuthorization': NO_EVENT,
  // G-COM-005-14: the hold ended before it was charged; as above, nobody declined the card
  'Payment:endUnchargedPayment': NO_EVENT,
  // G-COM-004-1 step 3 (ADR-0023): the ask is no fact yet; its end is announced
  'Payment:requestAuthorizationRelease': NO_EVENT,
  'Payment:withdrawReleaseToHold': NO_EVENT,
  'Payment:withdrawReleaseToCharge': NO_EVENT,
  'Payment:confirmAuthorizationRelease': PAYMENT_AUTHORIZATION_VOIDED,
  'Payment:endRefusedRelease': PAYMENT_AUTHORIZATION_VOIDED,
  'Payment:confirmCapture': Object.freeze({ by: BY_FACT, fact: 'CAPTURE_CONFIRMED' as const }),
  // FIX-COM-005 box 4: a charge that the provider reported and a person confirmed is a charge
  'Payment:confirmReportedCharge': Object.freeze({
    by: BY_FACT,
    fact: 'CAPTURE_CONFIRMED' as const,
  }),
  // nothing was charged and the hold stands as before
  'Payment:withdrawKeptHoldCharge': NO_EVENT,
  'Payment:completeRefund': Object.freeze({ by: BY_FACT, fact: 'REFUND_COMPLETED' as const }),
  // FIX-COM-005 box 4: a refund that Fixora never asked for went back to the homeowner all the same
  'Payment:recordFoundRefund': Object.freeze({ by: BY_FACT, fact: 'REFUND_COMPLETED' as const }),
  // G-COM-005-37: section 9 names no event for it, and nothing in Fixora acts on REFUND_COMPLETED yet
  'Payment:takeBackRefund': NO_EVENT,
  // FIX-COM-002 Part 12 (G-COM-004-7): DISPUTE_OPENED, from the dispute as recorded
  'Payment:openDispute': Object.freeze({ by: BY_FACT, fact: 'DISPUTE_OPENED' as const }),
  // FIX-COM-002 Part 3 (P3-D9): the payout moves a person's command or the release's answer makes
  'Payout:markPayoutEligible': PAYOUT_ELIGIBLE,
  'Payout:placePayoutHold': PAYOUT_HELD,
  // a pending ask is no fact of the provider's (as requestCapture)
  'Payout:requestPayoutRelease': NO_EVENT,
  // a retry is a pending ask as well; its answer announces RELEASED or FAILED again
  'Payout:retryPayoutRelease': NO_EVENT,
  'Payout:confirmPayoutRelease': PAYOUT_RELEASED,
  'Payout:failPayoutRelease': PAYOUT_FAILED,
  // FIX-COM-002 Part 5 (P5-D5, G-COM-002-8): a provider fact about a released payout
  'Payout:confirmPayoutPaid': PAYOUT_PAID,
  // FIX-COM-002 Part 10: a released payout the provider reports failed
  'Payout:failReleasedPayout': PAYOUT_FAILED,
  // FIX-COM-005 box 4: two people confirmed at the provider that what was announced before is not so
  'Payout:failPaidPayout': PAYOUT_FAILED,
  'Payout:confirmFailedPayoutPaid': PAYOUT_PAID,
});

/** The event each fact announces. */
export const EVENT_OF_FACT: Readonly<Record<CommerceFact['kind'], CommerceEventIdentity>> =
  Object.freeze({
    PAYMENT_CREATED,
    AUTHORIZATION_CONFIRMED: PAYMENT_AUTHORIZED,
    CAPTURE_CONFIRMED: PAYMENT_CAPTURED,
    CAPTURE_DECLINED: PAYMENT_CAPTURE_FAILED,
    REFUND_REQUESTED,
    REFUND_COMPLETED,
    DISPUTE_OPENED,
    DISPUTE_RESOLVED,
    RECONCILIATION_ITEM_OPENED: RECONCILIATION_EXCEPTION_CREATED,
    PAYEE_SETUP_REQUESTED,
  });

export interface SinkReaders {
  readonly payments: Pick<
    PaymentRepository,
    'loadPayment' | 'listAuthorizations' | 'listCaptures' | 'listRefunds' | 'listDisputes'
  >;
  readonly reconciliation: Pick<ReconciliationRepository, 'loadReconciliationItem'>;
  /** FIX-COM-002 Part 3: the payout as saved by a payout move. */
  readonly payoutRecords: Pick<PayoutRepository, 'loadPayout'>;
}

const missing = (what: string): TypeError =>
  new TypeError(`commerce outbox writer: the ${what} is not in the transaction`);

function envelope(
  identity: CommerceEventIdentity,
  aggregate: { readonly type: string; readonly id: string },
  actor: CommerceEventActor,
  at: Date,
  payload: object,
): CommerceOutboxEventInput {
  return Object.freeze({
    event_type: identity.eventType,
    event_version: identity.version,
    producer: COMMERCE_PRODUCER,
    aggregate_type: aggregate.type,
    aggregate_id: aggregate.id,
    occurred_at: at,
    actor_type: actor.type,
    actor_id: actor.id,
    market_id: null,
    causation_id: null,
    // a copy as a plain object: the outbox takes a JSON record, not the named payload interface
    payload: { ...payload },
  });
}

const paymentAggregate = (payment: Payment) => ({ type: 'Payment', id: payment.id });

async function paymentOf(readers: SinkReaders, tx: Transaction, id: string): Promise<Payment> {
  const payment = await readers.payments.loadPayment(tx, id);
  if (payment === undefined) throw missing('payment');
  return payment;
}

/** The event of one fact, from the rows as saved. */
async function eventOfFact(
  readers: SinkReaders,
  tx: Transaction,
  fact: CommerceFact,
  actor: CommerceEventActor,
): Promise<CommerceOutboxEventInput> {
  if (fact.kind === 'RECONCILIATION_ITEM_OPENED') {
    const item = await readers.reconciliation.loadReconciliationItem(tx, fact.reconciliationItemId);
    if (item === undefined) throw missing('reconciliation item');
    const payload: ReconciliationExceptionCreatedPayloadV2 = {
      reconciliation_item_id: item.id,
      payment_id: item.paymentId,
      kind: item.kind,
      difference: toWire(item.difference),
    };
    return envelope(
      RECONCILIATION_EXCEPTION_CREATED,
      { type: 'ReconciliationItem', id: item.id },
      actor,
      item.detectedAt,
      payload,
    );
  }
  if (fact.kind === 'PAYEE_SETUP_REQUESTED') {
    const payload: PayeeSetupRequestedPayloadV1 = {
      payee_organization_id: fact.payeeOrganizationId,
      requested_at: fact.requestedAt.toISOString(),
    };
    return envelope(
      PAYEE_SETUP_REQUESTED,
      { type: 'Payee', id: fact.payeeOrganizationId },
      actor,
      fact.requestedAt,
      payload,
    );
  }
  const payment = await paymentOf(readers, tx, fact.paymentId);
  switch (fact.kind) {
    case 'PAYMENT_CREATED': {
      const payload: PaymentCreatedPayloadV1 = {
        payment_id: payment.id,
        work_order_id: payment.workOrderId,
        payee_organization_id: payment.payeeOrganizationId,
        currency: payment.currency,
        payment_state: 'CREATED',
      };
      if (payment.state !== 'CREATED') throw missing('created payment');
      return envelope(
        PAYMENT_CREATED,
        paymentAggregate(payment),
        actor,
        payment.createdAt,
        payload,
      );
    }
    case 'AUTHORIZATION_CONFIRMED': {
      const hold = (await readers.payments.listAuthorizations(tx, payment.id)).find(
        (a) => a.id === fact.paymentAuthorizationId,
      );
      if (hold === undefined || payment.state !== 'AUTHORIZED') throw missing('authorization');
      const payload: PaymentAuthorizedPayloadV1 = {
        payment_id: payment.id,
        work_order_id: payment.workOrderId,
        payment_authorization_id: hold.id,
        sequence_number: hold.sequenceNumber,
        scope_version_id: hold.scopeVersionId,
        amount: toWire(hold.amount),
        payment_state: 'AUTHORIZED',
      };
      return envelope(PAYMENT_AUTHORIZED, paymentAggregate(payment), actor, hold.authorizedAt, {
        ...payload,
      });
    }
    case 'CAPTURE_CONFIRMED': {
      const capture = (await readers.payments.listCaptures(tx, payment.id)).find(
        (c) => c.id === fact.paymentCaptureId,
      );
      if (capture === undefined || payment.state !== 'CAPTURED') throw missing('capture');
      const payload: PaymentCapturedPayloadV1 = {
        payment_id: payment.id,
        work_order_id: payment.workOrderId,
        payment_capture_id: capture.id,
        amount: toWire(capture.amount),
        payment_state: 'CAPTURED',
      };
      return envelope(PAYMENT_CAPTURED, paymentAggregate(payment), actor, capture.capturedAt, {
        ...payload,
      });
    }
    case 'CAPTURE_DECLINED': {
      const item = await readers.reconciliation.loadReconciliationItem(
        tx,
        fact.reconciliationItemId,
      );
      if (item?.paymentId !== payment.id || payment.state !== 'CAPTURE_PENDING') {
        throw missing('declined capture item');
      }
      const payload: PaymentCaptureFailedPayloadV1 = {
        payment_id: payment.id,
        work_order_id: payment.workOrderId,
        reconciliation_item_id: item.id,
        payment_state: 'CAPTURE_PENDING',
      };
      return envelope(PAYMENT_CAPTURE_FAILED, paymentAggregate(payment), actor, item.detectedAt, {
        ...payload,
      });
    }
    case 'DISPUTE_OPENED':
    case 'DISPUTE_RESOLVED': {
      const dispute = (await readers.payments.listDisputes(tx, payment.id)).find(
        (d) => d.id === fact.disputeId,
      );
      if (dispute === undefined || payment.state !== 'DISPUTED') throw missing('dispute');
      const common = {
        payment_id: payment.id,
        work_order_id: payment.workOrderId,
        dispute_id: dispute.id,
        amount: toWire(dispute.amount),
      };
      if (fact.kind === 'DISPUTE_OPENED') {
        const payload: DisputeOpenedPayloadV1 = { ...common, payment_state: 'DISPUTED' };
        return envelope(DISPUTE_OPENED, paymentAggregate(payment), actor, dispute.openedAt, {
          ...payload,
        });
      }
      if (
        dispute.status !== 'RESOLVED' ||
        dispute.resolvedAt === null ||
        dispute.outcome === null
      ) {
        throw missing('resolved dispute with its outcome');
      }
      const payload: DisputeResolvedPayloadV1 = {
        ...common,
        outcome: dispute.outcome,
        payment_state: 'DISPUTED',
      };
      return envelope(DISPUTE_RESOLVED, paymentAggregate(payment), actor, dispute.resolvedAt, {
        ...payload,
      });
    }
    case 'REFUND_REQUESTED':
    case 'REFUND_COMPLETED': {
      const refund = (await readers.payments.listRefunds(tx, payment.id)).find(
        (r) => r.id === fact.refundId,
      );
      if (refund === undefined) throw missing('refund');
      if (fact.kind === 'REFUND_REQUESTED') {
        if (refund.status !== 'REQUESTED') throw missing('requested refund');
        const payload: RefundRequestedPayloadV1 = {
          payment_id: payment.id,
          work_order_id: payment.workOrderId,
          refund_id: refund.id,
          amount: toWire(refund.amount),
        };
        return envelope(REFUND_REQUESTED, paymentAggregate(payment), actor, refund.requestedAt, {
          ...payload,
        });
      }
      const refunded = await refundedStateOf(readers, tx, payment);
      if (refund.status !== 'COMPLETED' || refund.completedAt === null || refunded === undefined) {
        throw missing('completed refund');
      }
      const payload: RefundCompletedPayloadV1 = {
        payment_id: payment.id,
        work_order_id: payment.workOrderId,
        refund_id: refund.id,
        amount: toWire(refundedAmount(refund)),
        payment_state: refunded,
      };
      return envelope(REFUND_COMPLETED, paymentAggregate(payment), actor, refund.completedAt, {
        ...payload,
      });
    }
  }
}

/**
 * What `REFUND_COMPLETED` tells about the payment. A recorded charge that was disputed too stays `DISPUTED` after
 * its refund (G-COM-005-16); the event then tells how much of the charge was refunded, by the same rule.
 */
async function refundedStateOf(
  readers: SinkReaders,
  tx: Transaction,
  payment: Payment,
): Promise<RefundCompletedPayloadV1['payment_state'] | undefined> {
  if (payment.state === 'PARTIALLY_REFUNDED' || payment.state === 'REFUNDED') return payment.state;
  if (payment.state !== 'DISPUTED') return undefined;
  const refunds = await readers.payments.listRefunds(tx, payment.id);
  const back = sum(
    payment.currency,
    refunds.filter((r) => r.status === 'COMPLETED').map(refundedAmount),
  );
  const captured = capturedAmount(payment, await readers.payments.listCaptures(tx, payment.id));
  return compare(back, captured) >= 0 ? 'REFUNDED' : 'PARTIALLY_REFUNDED';
}

/** The state each payout event announces (FIX-COM-002 Part 3, P3-D9). */
const PAYOUT_EVENT_STATE: ReadonlyMap<CommerceEventIdentity, string> = new Map([
  [PAYOUT_ELIGIBLE, 'ELIGIBLE'],
  [PAYOUT_HELD, 'HOLD'],
  [PAYOUT_RELEASED, 'RELEASED'],
  [PAYOUT_FAILED, 'FAILED'],
  [PAYOUT_PAID, 'PAID'],
]);

/** The event a record announces by itself, from the payment or payout as saved. */
async function eventOfRecord(
  readers: SinkReaders,
  tx: Transaction,
  record: TransitionRecord,
  identity: CommerceEventIdentity,
  actor: CommerceEventActor,
): Promise<CommerceOutboxEventInput> {
  const payoutState = PAYOUT_EVENT_STATE.get(identity);
  if (payoutState !== undefined) {
    const payout = await readers.payoutRecords.loadPayout(tx, record.aggregateId);
    // each payout move is handed over right after its own save, so the row is in the move's state
    if (payout?.state !== payoutState || record.to !== payoutState) throw missing('payout');
    const payload: PayoutEventPayloadV1<string> = {
      payout_id: payout.id,
      payment_id: payout.paymentId,
      payee_organization_id: payout.payeeOrganizationId,
      amount: toWire(payout.amount),
      payout_state: payoutState,
    };
    return envelope(
      identity,
      { type: 'Payout', id: payout.id },
      actor,
      payout.stateChangedAt,
      payload,
    );
  }
  if (identity === PAYMENT_AUTHORIZATION_VOIDED) {
    const payment = await paymentOf(readers, tx, record.aggregateId);
    const hold = latestHold(await readers.payments.listAuthorizations(tx, payment.id));
    if (payment.state !== 'VOIDED' || hold === undefined) throw missing('released hold');
    const payload: PaymentAuthorizationVoidedPayloadV1 = {
      payment_id: payment.id,
      work_order_id: payment.workOrderId,
      amount: toWire(hold.amount),
      payment_state: 'VOIDED',
    };
    return envelope(identity, paymentAggregate(payment), actor, payment.stateChangedAt, payload);
  }
  if (identity !== PAYMENT_AUTHORIZATION_FAILED) {
    throw new TypeError(`commerce outbox writer: no builder for ${identity.constant}`);
  }
  const payment = await paymentOf(readers, tx, record.aggregateId);
  if (payment.state !== 'AUTH_FAILED') throw missing('failed authorization');
  const payload: PaymentAuthorizationFailedPayloadV1 = {
    payment_id: payment.id,
    work_order_id: payment.workOrderId,
    payment_state: 'AUTH_FAILED',
  };
  return envelope(identity, paymentAggregate(payment), actor, payment.stateChangedAt, payload);
}

/**
 * The events of one change, in order: each record's (or its fact's), then the facts no record
 * named. Pure decision over the table; the rows are read in `tx`.
 */
export async function eventsOfChange(
  readers: SinkReaders,
  tx: Transaction,
  records: readonly TransitionRecord[],
  context: TransitionContext,
): Promise<readonly CommerceOutboxEventInput[]> {
  const facts = [...context.facts];
  const used = new Set<number>();
  const events: CommerceOutboxEventInput[] = [];
  for (const record of records) {
    const key = `${record.aggregate}:${record.operation}`;
    const entry = EVENT_OF_RECORD[key];
    if (entry === undefined) {
      throw new TypeError(
        `the transition ${key} has no entry in the event table (FIX-COM-004 D-3)`,
      );
    }
    if (entry === NO_EVENT) continue;
    if (entry === PART_2) {
      throw new TypeError(`the transition ${key} announces an event Part 2 registers (D-1)`);
    }
    if ('by' in entry) {
      const index = facts.findIndex(
        (f, i) =>
          !used.has(i) &&
          f.kind === entry.fact &&
          'paymentId' in f &&
          f.paymentId === record.aggregateId,
      );
      if (index < 0) throw new TypeError(`the transition ${key} arrived without its ${entry.fact}`);
      used.add(index);
      const fact = facts[index];
      if (fact === undefined) throw new TypeError('unreachable');
      events.push(await eventOfFact(readers, tx, fact, context.actor));
      continue;
    }
    events.push(await eventOfRecord(readers, tx, record, entry, context.actor));
  }
  for (const [index, fact] of facts.entries()) {
    if (used.has(index)) continue;
    events.push(await eventOfFact(readers, tx, fact, context.actor));
  }
  return events;
}

/** The outbox writer over this domain's own repositories (D-3, D-13). */
export function createOutboxTransitionSink(deps: {
  readonly outbox: CommerceOutbox;
  readonly readers: SinkReaders;
}): TransitionSink {
  return Object.freeze({
    kind: 'OUTBOX' as const,
    async record(
      tx: Transaction,
      records: readonly TransitionRecord[],
      context: TransitionContext,
    ): Promise<void> {
      for (const event of await eventsOfChange(deps.readers, tx, records, context)) {
        await deps.outbox.append(tx, event);
      }
    },
  });
}
