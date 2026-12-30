import type { Transaction } from '@fixora/platform-database';
import { isAppError } from '@fixora/platform-errors';

import type { Payment, PaymentAuthorization } from '../../domain/aggregates/model.js';
import { COMMERCE_APPROVED_PRICE_UNAVAILABLE } from '../../domain/errors/commerce-application-errors.js';
import {
  COMMERCE_AMOUNT_NOT_ALLOWED,
  COMMERCE_PRECONDITION_NOT_MET,
} from '../../domain/errors/commerce-rule-errors.js';
import {
  latestHold,
  prepareAuthorizationAdjustment,
} from '../../domain/state-machines/payment-operations.js';
import { precondition } from '../../domain/state-machines/common.js';
import { earlierRequestInTheWay, requireNoEarlierRequest } from './earlier-requests.js';
import { isEverSaidCharged } from './ended-payments.js';
import {
  type CommerceRuntime,
  type UserActor,
  approvedPriceOf,
  personOf,
  requireExpectedVersion,
  requireSeenScope,
} from './runtime.js';

/**
 * Whether the hold of a payment may be raised to the newly approved price (OD-W6-03; FIX-HO-013 H-5).
 * One function holds the rules: `AdjustAuthorization` throws its refusal, and the payer's status read
 * turns it into a statement, so the page never offers what the command refuses.
 */

/** Every rule of a raise, in the command's order: throws the refusal, or answers what to ask. */
export async function prepareHoldRaise(
  runtime: CommerceRuntime,
  tx: Transaction,
  input: {
    readonly payment: Payment;
    readonly actor: UserActor;
    readonly expectedVersion?: unknown;
    readonly seenScopeVersionId?: unknown;
  },
): Promise<
  ReturnType<typeof prepareAuthorizationAdjustment> & { readonly held: PaymentAuthorization }
> {
  const { payment, actor, expectedVersion } = input;
  const price = await approvedPriceOf(runtime, payment.workOrderId, payment.currency);
  const authorizations = await runtime.payments.listAuthorizations(tx, payment.id);
  requireExpectedVersion(payment.version, expectedVersion);
  requireSeenScope(payment, price, input.seenScopeVersionId);
  const asked = prepareAuthorizationAdjustment(payment, {
    actor: personOf(actor),
    authorizations,
    approvedPrice: price,
  });
  // a hold that may have been charged is not raised; the claim asks again (G-COM-005-24)
  if (await isEverSaidCharged(runtime, tx, payment)) throw precondition('CHARGE_REPORTED');
  await requireNoEarlierRequest(runtime, tx, 'adjustAuthorization', payment);
  const held = latestHold(authorizations);
  if (held === undefined) throw new Error('prepareAuthorizationAdjustment passed with no hold');
  return Object.freeze({ ...asked, held });
}

/**
 * What the payer's page is told about raising the hold; `null` offers nothing:
 *
 * - `NEEDED`: the approved price is above the hold and was not asked for yet;
 * - `WAITING`: asked, there is no final answer yet, and no person was told about it;
 * - `NOT_RAISED`: the last request for this scope version ended without a confirmed raise; it may be
 *   asked again;
 * - `CHECKING`: the outcome is not clear, and an open item about it is with a person.
 */
export type HoldRaise = 'NEEDED' | 'WAITING' | 'NOT_RAISED' | 'CHECKING';

/** The refusals of a raise that are an answer. Anything else is a failure and stays one. */
const ANSWERS: ReadonlySet<string> = new Set([
  COMMERCE_APPROVED_PRICE_UNAVAILABLE.code,
  COMMERCE_AMOUNT_NOT_ALLOWED.code,
  COMMERCE_PRECONDITION_NOT_MET.code,
]);

export async function holdRaiseOf(
  runtime: CommerceRuntime,
  tx: Transaction,
  input: { readonly payment: Payment; readonly actor: UserActor },
): Promise<HoldRaise | null> {
  const { payment } = input;
  // no provider is composed, or the payment holds nothing that could be raised
  if (runtime.providers === undefined || payment.state !== 'AUTHORIZED') return null;
  const raises = async () =>
    (await runtime.intents.listIntentsForPayment(tx, payment.id)).filter(
      (intent) => intent.providerOperation === 'adjustAuthorization',
    );
  try {
    const { hold } = await prepareHoldRaise(runtime, tx, input);
    const asked = (await raises()).some((intent) => intent.scopeVersionId === hold.scopeVersionId);
    return asked ? 'NOT_RAISED' : 'NEEDED';
  } catch (error) {
    if (!isAppError(error) || !ANSWERS.has(error.code)) throw error;
    // the other rules come first, so what is refused here for an earlier request would be needed
    if (error.code !== COMMERCE_PRECONDITION_NOT_MET.code) return null;
    const reason = await earlierRequestInTheWay(runtime, tx, 'adjustAuthorization', payment);
    if (reason === undefined || error.details?.precondition !== reason) return null;
    // "a person is checking it" is said only while an open item says so (review of #868, LOW 1)
    for (const { operationId } of await raises()) {
      const items = await runtime.reconciliation.listItemsOfOperation(tx, operationId);
      if (items.some((item) => item.status === 'OPEN')) return 'CHECKING';
    }
    return 'WAITING';
  }
}
