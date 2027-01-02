import { AppError } from '@fixora/platform-errors';

import type { Payment } from '../../domain/aggregates/model.js';
import { COMMERCE_REFUND_NOT_FOUND } from '../../domain/errors/commerce-errors.js';
import { holdOfferOf } from '../commands/hold-raise.js';
import {
  type CommerceRuntime,
  approvedPriceOf,
  approvedScopeOf,
  notParticipant,
  partiesOf,
  readId,
  requireDatabase,
} from '../commands/runtime.js';
import {
  type PaymentDto,
  type PaymentStatusDto,
  type RefundDto,
  type StaffPaymentDto,
  publishedStateOf,
  toPaymentDto,
  toPayerRefundDto,
  toStaffRefundDto,
  toStaffPaymentDto,
} from './dto.js';
import type { StaffPaymentRuntime } from './facts.js';
import { heldPaymentNow, paymentFactsNow, staffPaymentFactsNow } from './one-moment.js';

/**
 * The Part 1 queries of specification section 8 (FIX-COM-002 plan section 3): each runs in its own
 * transaction on the request pool and enforces authorization itself (section 8: "Queries MUST
 * enforce authorization"). A homeowner reads only a payment they pay (OD-W6-18 A; OD-SVC-006-03 C:
 * the request's creator only); anyone else, an unknown payment included, answers as a
 * non-participant. Staff read through the staff view.
 */
export type PaymentViewer =
  { readonly kind: 'payer'; readonly userId: string } | { readonly kind: 'staff' };

function assertViewer(viewer: unknown): asserts viewer is PaymentViewer {
  const kind = (viewer as { readonly kind?: unknown } | null)?.kind;
  if (kind !== 'staff' && kind !== 'payer') {
    throw new TypeError('commerce queries: viewer must be payer or staff');
  }
}

/** `GetPayment`: the payer's view. */
export async function getPayment(
  runtime: CommerceRuntime,
  viewer: { readonly kind: 'payer'; readonly userId: string },
  paymentId: unknown,
): Promise<PaymentDto> {
  assertViewer(viewer);
  const id = readId(paymentId, 'payment_id');
  return requireDatabase(runtime).transaction(async (tx) =>
    toPaymentDto(
      await paymentFactsNow(runtime, tx, id, ({ payment }) => {
        if (payment.payerUserId !== viewer.userId) throw notParticipant();
      }),
    ),
  );
}

/** `GetPayment`, the staff view: with the fee split, the intents, the items and the payouts. */
export async function getPaymentAsStaff(
  runtime: StaffPaymentRuntime,
  paymentId: unknown,
): Promise<StaffPaymentDto> {
  const id = readId(paymentId, 'payment_id');
  return requireDatabase(runtime).transaction(async (tx) =>
    toStaffPaymentDto(await staffPaymentFactsNow(runtime, tx, id)),
  );
}

/**
 * `GetPaymentStatus` of a work order: the id, state and version of the job's own payment, or none. That is its
 * live one, else the newest that failed; never one that was charged beside it (G-COM-005-16). Only the
 * request's creator may read it (the parties port), so a household member learns nothing.
 */
export async function getPaymentStatus(
  runtime: CommerceRuntime,
  viewer: { readonly kind: 'payer'; readonly userId: string },
  workOrderId: unknown,
): Promise<PaymentStatusDto> {
  const id = readId(workOrderId, 'work_order_id');
  const scope = await approvedScopeOf(runtime, id);
  if (scope === undefined) throw notParticipant();
  const parties = await partiesOf(runtime, scope);
  if (parties?.payerUserId !== viewer.userId) throw notParticipant();
  return requireDatabase(runtime).transaction(async (tx) => {
    const payments = (await runtime.payments.listPaymentsForWorkOrder(tx, id)).filter(
      (p) => p.payerUserId === viewer.userId,
    );
    const own = payments
      .filter((p) => !p.besideLive)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id));
    const found = own.find((p) => p.state !== 'AUTH_FAILED') ?? own[0];
    const actor = { type: 'user', userId: viewer.userId } as const;
    // only a held payment has an offer, and its hold may be made while the offer is worked out
    const offerNow = async (held: Payment) => {
      // another domain is asked before the payment may be locked, once; a refusal is part of the offer
      const price = approvedPriceOf(runtime, held.workOrderId, held.currency);
      await price.catch(() => undefined);
      return heldPaymentNow(runtime, tx, held, (payment) =>
        holdOfferOf(runtime, tx, { payment, actor, approvedPrice: () => price }),
      );
    };
    const { payment: main, result: offer } =
      found?.state === 'AUTHORIZED' ? await offerNow(found) : { payment: found, result: null };
    const newHold = offer?.replacement ?? null;
    return Object.freeze({
      work_order_id: id,
      charged_beside: Object.freeze(payments.filter((p) => p.besideLive).map((p) => p.id)),
      payment_available: runtime.providers !== undefined,
      payment:
        main === undefined
          ? null
          : Object.freeze({
              id: main.id,
              ...publishedStateOf(main.state),
              version: main.version,
              state_changed_at: main.stateChangedAt.toISOString(),
              // FIX-HO-013 H-5: the rules of `AdjustAuthorization`, as a statement
              hold_raise: offer?.raise ?? null,
              hold_replacement:
                newHold === null
                  ? null
                  : Object.freeze({
                      reason: newHold.reason,
                      standing: newHold.standing,
                      both_holds_may_show: newHold.bothHoldsMayShow,
                      ...(newHold.cardNotAccepted === null
                        ? {}
                        : { method_not_accepted: newHold.cardNotAccepted }),
                    }),
            }),
    });
  });
}

/** `GetRefund`: one refund of a payment the viewer pays, or any for staff. */
export async function getRefund(
  runtime: CommerceRuntime,
  viewer: PaymentViewer,
  paymentId: unknown,
  refundId: unknown,
): Promise<RefundDto> {
  assertViewer(viewer);
  const id = readId(paymentId, 'payment_id');
  const refund = readId(refundId, 'refund_id');
  return requireDatabase(runtime).transaction(async (tx) => {
    const facts = await paymentFactsNow(runtime, tx, id, ({ payment }) => {
      if (viewer.kind === 'payer' && payment.payerUserId !== viewer.userId) throw notParticipant();
    });
    const found = facts.refunds.find((r) => r.id === refund);
    if (found === undefined) throw new AppError(COMMERCE_REFUND_NOT_FOUND);
    if (viewer.kind === 'staff') return toStaffRefundDto(found, facts);
    return toPayerRefundDto(found, facts);
  });
}
