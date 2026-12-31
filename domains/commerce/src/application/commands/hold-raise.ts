import { type Money, compare } from '@fixora/money';
import type { Transaction } from '@fixora/platform-database';
import { isAppError } from '@fixora/platform-errors';
import { readPaymentCallStanding } from '@fixora/platform-payments';

import type {
  Payment,
  PaymentAuthorization,
  ProviderCallIntent,
} from '../../domain/aggregates/model.js';
import { COMMERCE_APPROVED_PRICE_UNAVAILABLE } from '../../domain/errors/commerce-application-errors.js';
import {
  COMMERCE_AMOUNT_NOT_ALLOWED,
  COMMERCE_PRECONDITION_NOT_MET,
} from '../../domain/errors/commerce-rule-errors.js';
import { type ApprovedPrice, precondition } from '../../domain/state-machines/common.js';
import {
  isHoldKnownOver,
  isHoldLapsed,
  latestHold,
  prepareAuthorizationAdjustment,
  prepareAuthorizationReplacement,
} from '../../domain/state-machines/payment-operations.js';
import { tookNothing } from './capture-attempts.js';
import { isEverSaidCharged, isReplacedHoldInDoubt } from './ended-payments.js';
import {
  earlierRequestInTheWay,
  requestInTheWay,
  requireNoEarlierRequest,
} from './earlier-requests.js';
import {
  type CommerceRuntime,
  type UserActor,
  approvedPriceOf,
  personOf,
  requireExpectedVersion,
  requireProviders,
  requireSeenScope,
} from './runtime.js';

/**
 * Whether more may be held for a payment (OD-W6-03; FIX-HO-013 H-5), and how: its hold is raised, or a new
 * one takes its place (ADR-0023 RH-11; G-HO-013-H5-1). One function holds the rules: `AdjustAuthorization`
 * throws its refusal, and the payer's status read turns it into a statement, so the page never offers what
 * the command refuses.
 */

/** What to ask: `replacement` is absent for a raise. */
export type HoldAsk = ReturnType<typeof prepareAuthorizationAdjustment> & {
  /** The hold that is raised, or that the new one takes the place of. */
  readonly held: PaymentAuthorization;
  readonly replacement?: DueReplacement;
};

/** Why a new hold is made, said by the two totals only: never by the card, or by whether the earlier hold ran out. */
export type ReplacementReason = 'NEW_TOTAL' | 'HOLD_RAN_OUT';

interface DueReplacement {
  readonly reason: ReplacementReason;
  /** The provider said so itself; not only that the hold is older than it usually keeps one. */
  readonly heldRanOut: boolean;
}

const reasonFor = (next: Money, earlier: Money): ReplacementReason =>
  compare(next, earlier) > 0 ? 'NEW_TOTAL' : 'HOLD_RAN_OUT';

/**
 * G-COM-002-7: whether the company must be active for this ask. Only for a new hold of the same total after the
 * earlier one ran out. A higher total is approved extra work under way and waits for nothing, on any card, and
 * neither does a raise. The card entry, the question before the command and the command all ask here.
 */
export const needsActivePayee = ({ replacement }: HoldAsk): boolean =>
  replacement?.reason === 'HOLD_RAN_OUT';

const isMoreHeld = (intent: ProviderCallIntent): boolean =>
  intent.providerOperation === 'adjustAuthorization' ||
  intent.providerOperation === 'replaceAuthorization';

/** Whether the bank declined this request. Nothing else says that it did not accept the card. */
const isCardDeclined = async (
  tx: Transaction,
  { operationId }: Pick<ProviderCallIntent, 'operationId'>,
): Promise<boolean> => (await readPaymentCallStanding(tx, operationId))?.ownAnswer === 'DECLINED';

/**
 * Whether the provider itself answered no to this request: the bank declined, or the provider refused it, for example
 * because the hold is gone or Fixora's own access is wrong. Not one that never arrived, was not reached or is unclear.
 */
async function isAnsweredNo(tx: Transaction, intent: ProviderCallIntent): Promise<boolean> {
  if (await isCardDeclined(tx, intent)) return true;
  return intent.notTakenAt === null && (await tookNothing(tx, intent)) === 'REJECTED';
}

/** Whether the provider said no to raising the hold to this very price: asked again it would answer the same. */
async function isRaiseDeclined(
  runtime: CommerceRuntime,
  tx: Transaction,
  payment: Payment,
  price: ApprovedPrice,
): Promise<boolean> {
  for (const intent of await runtime.intents.listIntentsForPayment(tx, payment.id)) {
    if (
      intent.providerOperation === 'adjustAuthorization' &&
      intent.scopeVersionId === price.scopeVersionId &&
      (await isAnsweredNo(tx, intent))
    ) {
      return true;
    }
  }
  return false;
}

/** Every rule of the ask, in the command's order: throws the refusal, or answers what to ask. */
export async function prepareHoldRaise(
  runtime: CommerceRuntime,
  tx: Transaction,
  input: {
    readonly payment: Payment;
    readonly actor: UserActor;
    readonly expectedVersion?: unknown;
    /** The payer entered another card: a hold cannot move to it, so a new one is made. */
    readonly otherCard?: boolean;
    /** The approved scope version that the payer saw; absent where no hold is asked for: a read, the entry of a card. */
    readonly seenScopeVersionId?: unknown;
    /** The approved price, when the caller asked for it already. */
    readonly approvedPrice?: () => Promise<ApprovedPrice>;
  },
): Promise<HoldAsk> {
  const { payment, actor, expectedVersion } = input;
  const approvedPrice = await (input.approvedPrice?.() ??
    approvedPriceOf(runtime, payment.workOrderId, payment.currency));
  const authorizations = await runtime.payments.listAuthorizations(tx, payment.id);
  requireExpectedVersion(payment.version, expectedVersion);
  // before the choice between a raise and a new hold: nobody agrees to a price they did not see (G-COM-005-33)
  requireSeenScope(payment, approvedPrice, input.seenScopeVersionId);
  const now = runtime.clock();
  const asking = { actor: personOf(actor), authorizations, approvedPrice };
  const ranOut = isHoldLapsed(authorizations, now);
  const { gateway } = requireProviders(runtime);
  const raises =
    input.otherCard !== true &&
    !ranOut &&
    gateway.raisesHolds &&
    !(await isRaiseDeclined(runtime, tx, payment, approvedPrice));
  if (raises) {
    const asked = prepareAuthorizationAdjustment(payment, asking);
    // a hold that may have been charged is not raised; the claim asks again (G-COM-005-24)
    if (await isEverSaidCharged(runtime, tx, payment)) throw precondition('CHARGE_REPORTED');
    await requireNoEarlierRequest(runtime, tx, 'adjustAuthorization', payment);
    const held = latestHold(authorizations);
    if (held === undefined) throw new Error('prepareAuthorizationAdjustment passed with no hold');
    return Object.freeze({ ...asked, held });
  }
  const { replaced, ...asked } = prepareAuthorizationReplacement(payment, { ...asking, now });
  // RH-14: with two holds the second one could be charged as well; the claim asks again
  if (await isEverSaidCharged(runtime, tx, payment)) throw precondition('CHARGE_REPORTED');
  await requireNoEarlierRequest(runtime, tx, 'replaceAuthorization', payment);
  const reason = reasonFor(asked.hold.amount, replaced.amount);
  const heldRanOut = isHoldKnownOver(authorizations, now);
  return Object.freeze({ ...asked, held: replaced, replacement: { reason, heldRanOut } });
}

/**
 * What the payer's page is told about raising the hold; `null` offers nothing:
 *
 * - `NEEDED`: the approved price is above the hold and was not asked for yet;
 * - `WAITING`: asked, there is no final answer yet, and no person was told about it;
 * - `NOT_RAISED`: the last request for this scope version ended without a confirmed raise; it may be
 *   asked again;
 * - `CHECKING`: the outcome is not clear, and an open item about it is with a person; also while something says
 *   that a hold was charged that a new one took the place of.
 */
export type HoldRaise = 'NEEDED' | 'WAITING' | 'NOT_RAISED' | 'CHECKING';

/** The card of the hold that stood, one that the payer entered for the request, or one after the other. */
export type RefusedCard = 'EARLIER_CARD' | 'ENTERED_CARD' | 'BOTH_CARDS';

/**
 * The same when a new hold is needed instead of a raise, with why: more was approved, or the hold ran out.
 * `bothHoldsMayShow`: the earlier hold may still be on the card, so the bank can show both for a short time;
 * the payer is told before they ask.
 */
export interface HoldReplacement {
  readonly reason: ReplacementReason;
  readonly standing: HoldRaise;
  readonly bothHoldsMayShow: boolean;
  /** Which cards the bank declined for this total; `null` when the last request was not declined. */
  readonly cardNotAccepted: RefusedCard | null;
}

export interface HoldOffer {
  /** Null as well when the hold ran out at the same price: nothing is raised then. */
  readonly raise: HoldRaise | null;
  readonly replacement: HoldReplacement | null;
}

const NOTHING: HoldOffer = Object.freeze({ raise: null, replacement: null });

/** The refusals that are an answer. Anything else is a failure and stays one. */
const ANSWERS: ReadonlySet<string> = new Set([
  COMMERCE_APPROVED_PRICE_UNAVAILABLE.code,
  COMMERCE_AMOUNT_NOT_ALLOWED.code,
  COMMERCE_PRECONDITION_NOT_MET.code,
]);

export async function holdOfferOf(
  runtime: CommerceRuntime,
  tx: Transaction,
  input: {
    readonly payment: Payment;
    readonly actor: UserActor;
    readonly approvedPrice?: () => Promise<ApprovedPrice>;
  },
): Promise<HoldOffer> {
  const { payment } = input;
  // no provider is composed, or the payment holds nothing that could be raised or replaced
  if (runtime.providers === undefined || payment.state !== 'AUTHORIZED') return NOTHING;
  if (await isReplacedHoldInDoubt(runtime, tx, payment)) {
    // RH-14: something says that a hold was charged that a new one took the place of. Nothing is asked and nothing
    // more is charged until a person has settled it, and the payer is told so
    const [before, last] = (await runtime.payments.listAuthorizations(tx, payment.id)).slice(-2);
    return offerOf('CHECKING', {
      reason:
        before === undefined || last === undefined
          ? 'HOLD_RAN_OUT'
          : reasonFor(last.amount, before.amount),
      heldRanOut: false,
    });
  }
  const requests = async () =>
    (await runtime.intents.listIntentsForPayment(tx, payment.id)).filter(isMoreHeld);
  try {
    const { hold, held, replacement } = await prepareHoldRaise(runtime, tx, input);
    const earlier = await requests();
    if (replacement?.reason !== 'HOLD_RAN_OUT') {
      const asked = earlier.filter((intent) => intent.scopeVersionId === hold.scopeVersionId);
      return await askedOffer(tx, asked, replacement);
    }
    // the same price: only what was asked since this hold was made is about its end
    const asked = earlier.filter((intent) => intent.paymentAuthorizationId === held.id);
    return await askedOffer(tx, asked, replacement);
  } catch (error) {
    if (!isAppError(error) || !ANSWERS.has(error.code)) throw error;
    // the other rules come first, so what is refused here for an earlier request would be needed
    if (error.code !== COMMERCE_PRECONDITION_NOT_MET.code) return NOTHING;
    const reason = await earlierRequestInTheWay(runtime, tx, 'adjustAuthorization', payment);
    if (reason === undefined || error.details?.precondition !== reason) return NOTHING;
    const earlier = await requests();
    const last = earlier.at(-1);
    const authorizations = await runtime.payments.listAuthorizations(tx, payment.id);
    const held = latestHold(authorizations);
    const replacement =
      last?.providerOperation === 'replaceAuthorization' && held !== undefined
        ? {
            reason: reasonFor(last.amount, held.amount),
            heldRanOut: isHoldKnownOver(authorizations, runtime.clock()),
          }
        : undefined;
    // "a person is checking it" is said only while an open item says so (review of #868, LOW 1)
    for (const request of earlier) {
      if ((await requestInTheWay(runtime, tx, request)) === undefined) continue;
      const { operationId } = request;
      const items = await runtime.reconciliation.listItemsOfOperation(tx, operationId);
      if (items.some((item) => item.status === 'OPEN')) return offerOf('CHECKING', replacement);
    }
    return offerOf('WAITING', replacement);
  }
}

/** What is offered while nothing is in the way: `asked` are the requests about this total so far, oldest first. */
async function askedOffer(
  tx: Transaction,
  asked: readonly ProviderCallIntent[],
  replacement: DueReplacement | undefined,
): Promise<HoldOffer> {
  const last = asked.at(-1);
  if (last === undefined) return offerOf('NEEDED', replacement);
  // refused for another reason: the card may not even have been asked, so nothing is said about it
  if (!(await isCardDeclined(tx, last))) return offerOf('NOT_RAISED', replacement);
  const declined = new Set<boolean>();
  for (const intent of asked) {
    if (await isCardDeclined(tx, intent)) declined.add(intent.enteredAnew);
  }
  const card =
    declined.size > 1 ? 'BOTH_CARDS' : last.enteredAnew ? 'ENTERED_CARD' : 'EARLIER_CARD';
  return offerOf('NOT_RAISED', replacement, card);
}

function offerOf(
  standing: HoldRaise,
  replacement: DueReplacement | undefined,
  cardNotAccepted: RefusedCard | null = null,
): HoldOffer {
  return Object.freeze({
    raise: replacement?.reason === 'HOLD_RAN_OUT' ? null : standing,
    replacement:
      replacement === undefined
        ? null
        : Object.freeze({
            reason: replacement.reason,
            standing,
            bothHoldsMayShow: !replacement.heldRanOut,
            cardNotAccepted,
          }),
  });
}
