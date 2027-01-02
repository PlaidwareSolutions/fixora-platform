import { type Money, applyRate, money, subtract } from '@fixora/money';
import {
  NEVER_CANCELLED,
  type ProviderCallContext,
  isProviderFailure,
} from '@fixora/platform-adapters';
import { VERSION_CONFLICT, type Transaction } from '@fixora/platform-database';
import { AppError, isAppError } from '@fixora/platform-errors';
import { getContext, runWithContext } from '@fixora/platform-observability';
import {
  type CallOutcome,
  type PaymentCallRequest,
  type PaymentCallResult,
  type PaymentProviderFact,
  type KeptClosedCallRead,
  type RefundListAnswer,
  type StatusReadScope,
  callPaymentProvider,
  isPaymentCallInLease,
  isPaymentCallInRepeatWindow,
  latestClosedCallRead,
  readChargeRefunds,
  readClosedCall,
  readHoldsSinceRequest,
  readNothingTaken,
  markAnswerCompared,
  readPaymentCall,
  readPaymentCallStanding,
  readUncomparedAnswer,
  resolvePaymentCall,
} from '@fixora/platform-payments';

import type {
  Payment,
  PaymentAuthorization,
  NotTakenCheck,
  ProviderCallIntent,
} from '../../domain/aggregates/model.js';
import { COMMERCE_WRITE_CONFLICT } from '../../domain/errors/commerce-errors.js';
import { COMMERCE_ACTOR_NOT_PERMITTED } from '../../domain/errors/commerce-rule-errors.js';
import type { FactSource, TransitionRecord } from '../../domain/state-machines/common.js';
import {
  type UntakenBasis,
  completeRefund,
  confirmAuthorization,
  confirmAuthorizationAdjustment,
  confirmAuthorizationReplacement,
  confirmAuthorizationRelease,
  withdrawKeptHoldCharge,
  withdrawUnsentRelease,
  confirmCapture,
  confirmReplacedHoldRelease,
  endUntakenAuthorization,
  failAuthorization,
  requireRetryStillSafe,
} from '../../domain/state-machines/payment-operations.js';
import { PAYMENT_STATES_CHARGED } from '../../domain/value-objects/vocabulary.js';
import type { CommerceEventActor, CommerceFact } from '../ports/ports.js';
import { openOwedItems } from './refund-owed-again.js';
import { listMoneyItems } from './customer-items.js';
import {
  isFoundBesideAnother,
  isListWithoutDoubt,
  isStrayHoldReported,
  judgeEveryHold,
  needsEveryHold,
  showsOwnHoldGone,
} from './every-hold.js';
import {
  isNumberUsedForUnknownHold,
  isRaisePending,
  notTakenScopeOf,
  notTakenStanding,
} from './not-taken.js';
import { PROVIDER_ANSWER_ACTOR } from './actors.js';
import {
  isCaptureAttempt,
  isChargeReported,
  isReplacedHoldRelease,
  itemsAbout,
  neverTaken,
  readCaptureStanding,
  tookNothing,
} from './capture-attempts.js';
import { earlierRequestInTheWay } from './earlier-requests.js';
import {
  type RefundCheckInput,
  isRefundListAsked,
  refundListToCheck,
  keepRefundCheck,
  refundsShown,
  uncheckedRefundInTheWay,
} from './refund-checks.js';
import { isEndedPaymentCharged, isEverSaidCharged } from './ended-payments.js';
import {
  holdOfRequest,
  holdToReadOf,
  holdToCheckOf,
  holdsSaidCharged,
  openItemsAboutHold,
  readStandingOf,
  isSaidChargedWhileFreed,
  readNeedsTwo,
} from './false-charge.js';
import { ReleaseBlocked, jobEndOf, requireReleaseStillSafe } from './hold-release.js';
import { CHARGED_JOB_ITEM } from './ended-job-charge.js';
import { holdsOf, isAnswerSetAside, isOtherHoldNamed, makesHold } from './holds.js';
import { KEPT_HOLD_ITEM, endDecisionOf } from './kept-hold-end.js';
import { severalHoldsOf } from './several-holds.js';
import { isUndecidedPayItem } from './undecided-pay-item.js';
import {
  AWAITS_PERSON,
  isPendingItem,
  isStepRecorded,
  itemsAboutRequest,
  repeatsConfirmedRead,
  pendingHoldReference,
} from './provider-record.js';
import {
  countFailedRefundAgain,
  failCountedRefundAgain,
  disputeStopsRefund,
  noOutsideRecordOfRefund,
  refundsFitTheCharge,
  replacedRefundsStillFailed,
  triedRefundWaits,
} from './refund-attempts.js';
import { foundRefundsSaidFailed, showsRecordedFailed } from './refund-failed.js';
import { refundNewsSinceAsked } from './refund-news.js';
import {
  type CommerceRuntime,
  approvedScopeOf,
  handOver,
  mayStillAskFor,
  requireDatabase,
  requireProviders,
  loadPayment,
} from './runtime.js';

/**
 * The advance of a recorded intent (FIX-COM-002 plan D-4, D-5; ADR-0019 PC-3 to PC-5, PC-8): what
 * runs once the ask committed, outside any transaction. It is idempotent and re-runnable by anyone
 * (the route's after-commit step, a staff `READ`, FIX-COM-004's sweep later):
 *
 * 1. the intent is read in a transaction of its own; a resolved one answers its resolution;
 * 2. the call is made through `callPaymentProvider` with the request rebuilt from the intent, which
 *    is identical each time (the record's fingerprint, PC-3), so a repeated advance never sends a
 *    second request: an answered call replays its record (PC-8), an unclear one answers RECONCILE;
 * 3. on RECONCILE, and only when a person asked for it (`read`), the call is settled from a bound
 *    status read (`resolvePaymentCall`, PC-5); a read-settled fact always needs a person (PC-5a B);
 * 4. the outcome is applied in a NEW transaction of Commerce's own: a fact that needs no person runs
 *    the FIX-COM-003 operation with Fixora's clock (`appliedAt`, D-26) and the intent's operation id
 *    as `askedUnder`; everything else opens ONE reconciliation item. Nothing is retried blindly.
 */

/** The closed list of reconciliation kinds Part 1 opens (plan D-5); opaque codes in the table. */
export const RECONCILIATION_KINDS = Object.freeze([
  'PROVIDER_OUTCOME_UNKNOWN',
  'PROVIDER_NOT_APPLIED',
  'PROVIDER_CALL_MISMATCH',
  'PROVIDER_ANSWER_CONFLICT',
  'PROVIDER_FACT_REFUSED',
  'PROVIDER_DECLINED',
  'CONFIRMATION_REQUIRED',
  'APPLY_CONFLICT',
  // G-COM-002-2: an authorization whose call was never recorded cannot be sent again (no method kept)
  'PROVIDER_CALL_NOT_SENT',
  // FIX-COM-004 review MAJOR-2: the sweep could not advance the intent at all (it would otherwise
  // head every oldest-first batch for good)
  'SWEEP_ADVANCE_FAILED',
  // re-review N-1: a call not sent because the work order was cancelled or its state unknown
  'WORK_ORDER_NOT_CHARGEABLE',
  // G-COM-004-1 step 3: the job ended and Fixora could not free the card hold by itself; also when a
  // charge is in the way, or when the work was completed first
  'HOLD_NOT_RELEASED',
  // G-COM-002-27: the card was charged, and the job ended before its work was completed (taken back or
  // cancelled during the charge or after it), or its completion has not reached Commerce for days. The payout is
  // refused, and nobody decided who gets the money
  'CHARGED_JOB_ENDED',
  // G-COM-002-6: a capture whose payout the creation sweep could not create (the provider's record
  // shows no fee or another amount, or the payee share does not exceed the fee, F-6)
  'PAYOUT_NOT_CREATED',
  // FIX-COM-002 Part 12 (owner decision 2026-12-02, OD-W6-13): a dispute the provider opened or
  // closed, recorded on its payment; a staff member handles each one and closes the item
  'DISPUTE_OPENED',
  'DISPUTE_CLOSED',
  // third review of G-COM-005-2: the provider reported a dispute that Fixora could not record (its
  // receipt is gone, or the sweep failed too often). It may be real: closed only after a person saw at
  // the provider that no dispute of the charge is open (`docs/runbooks/payment-dispute-item.md`)
  'DISPUTE_NOT_RECORDED',
  // G-COM-004-9: a provider report that matches no payment, by what a person checks at the provider
  // (`unmatched-items.ts`); such an item names no payment
  'UNMATCHED_AUTHORIZATION',
  'UNMATCHED_CAPTURE',
  'UNMATCHED_REFUND',
  'UNMATCHED_DISPUTE',
  'UNMATCHED_PAYOUT',
  // G-COM-002-7: a payment or payout was stopped because the provider does not say that the company's
  // account is active, or could not be asked (`payee-status.ts`); it names the company only
  'PAYEE_NOT_READY',
  // G-COM-006-3: the provider sent events nobody can read (`unreadable-events.ts`); it names no payment
  'UNREADABLE_PROVIDER_EVENT',
  // FIX-COM-005 box 4: a company's pay waits only because an owner's rule is missing (`undecided-pay.ts`):
  // for a charge that two people recorded (G-COM-005-16), or decided for unfinished work (G-COM-004-1), after a dispute that was lost or not won (G-COM-005-6), and after a
  // refund that was paid before the company was (OD-W6-06)
  'PAY_WAITS_CHARGE_DIFFERS',
  'PAY_WAITS_UNFINISHED_JOB',
  'PAY_WAITS_DISPUTE_LOST',
  'PAY_WAITS_DISPUTE_UNSETTLED',
  'PAY_WAITS_REFUND_PAID',
  'PAY_WAITS_REFUND_UNCLEAR',
  // G-COM-006-1: a card hold that was not charged ends soon, or ended (`hold-looks.ts`)
  'HOLD_ENDS_SOON',
  'HOLD_LAPSED',
] as const);
export type ReconciliationKind = (typeof RECONCILIATION_KINDS)[number];

/** What an advance did, for the caller and the tests; never returned to a client as a provider code. */
export type AdvanceOutcome =
  | { readonly kind: 'RESOLVED'; readonly resolution: 'APPLIED' | 'RECONCILIATION' }
  | { readonly kind: 'APPLIED'; readonly transitions: readonly TransitionRecord[] }
  | { readonly kind: 'ALREADY_APPLIED' }
  | { readonly kind: 'WAITING'; readonly reason: 'PENDING' | 'IN_PROGRESS' }
  | {
      readonly kind: 'RECONCILIATION';
      readonly reconciliationKind: ReconciliationKind;
      readonly reconciliationItemId: string;
      /** False when the intent stays open for a person's confirmation or a retry by a person. */
      readonly resolved: boolean;
    };

/** The intent's request, rebuilt identically from its fixed rows. */
async function requestOf(
  runtime: CommerceRuntime,
  tx: Transaction,
  intent: ProviderCallIntent,
  payment: Payment,
  paymentMethodReference: string | undefined,
): Promise<PaymentCallRequest | undefined> {
  const operationId = intent.operationId;
  const amount = intent.amount;
  switch (intent.providerOperation) {
    case 'authorize':
    case 'replaceAuthorization': {
      // no payment method is kept (FIX-COM-001 D-15): without the reference the command passed in
      // memory, the request cannot be rebuilt, and only the call record can be read. A new hold on the
      // card of the earlier one needs no reference
      const replaces = intent.providerOperation === 'replaceAuthorization';
      if (paymentMethodReference === undefined && (!replaces || intent.enteredAnew)) {
        return undefined;
      }
      const profile = await runtime.profiles.loadProfileReference(
        tx,
        payment.payerUserId,
        payment.provider,
        payment.payeeOrganizationId,
      );
      if (profile === undefined) {
        throw new Error(
          'advance: an authorization intent without its customer or method reference',
        );
      }
      const customerReference = profile.providerCustomerReference;
      if (replaces) {
        return {
          operation: 'replaceAuthorization',
          input: {
            operationId,
            replacedAuthorizationReference: await holdReferenceOf(runtime, tx, intent),
            customerReference,
            ...(paymentMethodReference === undefined ? {} : { paymentMethodReference }),
            amount,
          },
        };
      }
      if (paymentMethodReference === undefined) return undefined;
      return {
        operation: 'authorize',
        input: { operationId, customerReference, paymentMethodReference, amount },
      };
    }
    case 'adjustAuthorization':
    case 'capture': {
      const authorizationReference = await holdReferenceOf(runtime, tx, intent);
      if (intent.providerOperation === 'capture') {
        // FIX-COM-006 P2-D3 (ADR-0021 SC-3 item 3; OD-W6-05): the provider takes Fixora's fee as its
        // application fee, computed exactly as the split after the capture is (Commerce section 14):
        // the rate of the policy version the ask recorded, on the amount captured, rounded down
        const fee = intent.feePolicy;
        if (fee === null) throw new Error('advance: a capture intent without its fee policy');
        return {
          operation: 'capture',
          input: {
            operationId,
            authorizationReference,
            amount,
            platformFee: applyRate(amount, fee.rate, 'down'),
          },
        };
      }
      return {
        operation: 'adjustAuthorization',
        input: { operationId, authorizationReference, amount },
      };
    }
    case 'refund': {
      const capture = (await runtime.payments.listCaptures(tx, payment.id))[0];
      if (capture?.providerReference === null || capture === undefined) {
        throw new Error('advance: the payment has no captured provider reference to refund');
      }
      return {
        operation: 'refund',
        input: { operationId, captureReference: capture.providerReference, amount },
      };
    }
    case 'releaseAuthorization':
      return {
        operation: 'releaseAuthorization',
        input: {
          operationId,
          authorizationReference: await holdReferenceOf(runtime, tx, intent),
          amount,
        },
      };
  }
}

/** The provider's reference of the hold the intent names. */
async function holdReferenceOf(
  runtime: CommerceRuntime,
  tx: Transaction,
  intent: ProviderCallIntent,
): Promise<string> {
  const hold = (await runtime.payments.listAuthorizations(tx, intent.paymentId)).find(
    (a) => a.id === intent.paymentAuthorizationId,
  );
  if (hold?.providerReference === null || hold === undefined) {
    throw new Error('advance: the hold the intent names has no provider reference');
  }
  return hold.providerReference;
}

const CONFLICT_CODES: ReadonlySet<string> = new Set([
  VERSION_CONFLICT.code,
  COMMERCE_WRITE_CONFLICT.code,
]);
export const isWriteConflict = (error: unknown): error is AppError =>
  isAppError(error) && CONFLICT_CODES.has(error.code);
export const asksReconciliation = (error: unknown): error is AppError =>
  isAppError(error) && error.details?.reconciliation_required === true;

/** The provider's amount minus the asked amount, when the provider reported one; zero otherwise. */
function differenceOf(intent: ProviderCallIntent, fact: PaymentProviderFact | null): Money {
  const reported = fact?.amount ?? null;
  if (reported?.currency !== intent.amount.currency) return money(0n, intent.amount.currency);
  return subtract(reported, intent.amount);
}

/** The other asks to charge the intent's payment. */
async function otherCaptureAttempts(
  runtime: CommerceRuntime,
  tx: Transaction,
  intent: ProviderCallIntent,
): Promise<readonly ProviderCallIntent[]> {
  const intents = await runtime.intents.listIntentsForPayment(tx, intent.paymentId);
  return intents.filter((i) => isCaptureAttempt(i) && i.operationId !== intent.operationId);
}

/**
 * Whether another ask to charge the payment was handed to a person as declined. Its own answer says so also
 * after two people confirmed that it took nothing (G-COM-005-12 d; plan R-11: one announcement for each payment).
 */
async function anotherChargeWasDeclined(
  runtime: CommerceRuntime,
  tx: Transaction,
  intent: ProviderCallIntent,
): Promise<boolean> {
  for (const other of await otherCaptureAttempts(runtime, tx, intent)) {
    if ((await tookNothing(tx, other)) !== 'REJECTED') return true;
    if ((await readPaymentCallStanding(tx, other.operationId))?.ownAnswer === 'DECLINED')
      return true;
  }
  return false;
}

/**
 * Opens the intent's reconciliation item once (plan D-5): an intent already holding one keeps it.
 * `resolve` closes the intent as handed to a person; otherwise it stays open (an unclear call a read
 * may settle, or a fact waiting for a person's confirmation).
 */
export async function openReconciliation(
  runtime: CommerceRuntime,
  tx: Transaction,
  intent: ProviderCallIntent,
  kind: ReconciliationKind,
  options: {
    readonly resolve: boolean;
    readonly fact?: PaymentProviderFact | null;
    /** Who opened it (FIX-COM-004 D-5): the advance's system actor, or the confirming person. */
    readonly actor: CommerceEventActor;
    /** FIX-COM-004 Part 2 (P2-D5): the recorded provider event the new item is about. */
    readonly providerEventId?: string;
  },
): Promise<AdvanceOutcome> {
  let itemId = intent.reconciliationItemId;
  // what is said about a refund has one order with what staff do at the same time (G-COM-005-49)
  if (intent.providerOperation === 'refund') {
    await runtime.payments.lockPayment(tx, intent.paymentId);
  }
  const facts: CommerceFact[] = [];
  if (itemId === null) {
    const item = await runtime.reconciliation.createReconciliationItem(tx, {
      id: runtime.newId(),
      kind,
      paymentId: intent.paymentId,
      ...(options.providerEventId === undefined
        ? {}
        : { providerEventId: options.providerEventId }),
      difference: differenceOf(intent, options.fact ?? null),
      detectedAt: runtime.clock(),
    });
    const link = await runtime.intents.linkReconciliationItem(tx, intent.operationId, item.id);
    // review M2: the intent is read FOR UPDATE first, so another writer linking meanwhile is a
    // defect; refuse rather than leave a second, orphaned item
    if (!link.linked) throw new AppError(COMMERCE_WRITE_CONFLICT);
    itemId = item.id;
    // FIX-COM-004 D-3, D-4: RECONCILIATION_EXCEPTION_CREATED in the item's transaction
    facts.push({ kind: 'RECONCILIATION_ITEM_OPENED', reconciliationItemId: item.id });
  } else if (options.providerEventId !== undefined) {
    // G-COM-005-15: whoever loaded the page before this report has not seen it. The payment before its item
    await runtime.payments.lockPayment(tx, intent.paymentId);
    await runtime.reconciliation.reportJoinedItem(tx, itemId, options.providerEventId);
  }
  let resolvedNow = false;
  if (options.resolve) {
    const resolved = await runtime.intents.resolveIntent(tx, intent.operationId, {
      resolution: 'RECONCILIATION',
      resolvedAt: runtime.clock(),
    });
    resolvedNow = resolved.resolved;
  }
  // review MAJOR-3: a capture the provider declined publishes PAYMENT_CAPTURE_FAILED when the
  // decline is established, against the intent's item whether it is new or was opened earlier (an
  // unknown outcome, a confirmation, a sweep item); the decline resolves the intent, so it is
  // published once. The item keeps the kind it was opened with (D-5: an item's kind is fixed).
  // FIX-COM-005 (plan R-11): once per payment, not once per attempt. A staff member's second try that
  // is declined again is seen as its own open item; published again, each press would add a fraud
  // signal about the homeowner in Trust & Risk. An earlier attempt that was rejected published none
  if (
    kind === 'PROVIDER_DECLINED' &&
    intent.providerOperation === 'capture' &&
    resolvedNow &&
    !(await anotherChargeWasDeclined(runtime, tx, intent))
  ) {
    facts.push({
      kind: 'CAPTURE_DECLINED',
      paymentId: intent.paymentId,
      reconciliationItemId: itemId,
    });
  }
  await handOver(runtime, tx, intent.command, [], options.actor, facts);
  return Object.freeze({
    kind: 'RECONCILIATION',
    reconciliationKind: kind,
    reconciliationItemId: itemId,
    resolved: options.resolve,
  });
}

/**
 * FIX-COM-004 Part 2 (P2-D4, P2-D6): an item for an intent that is resolved already, so it cannot take
 * the intent's one link: about the intent's payment, naming the provider event when there is one,
 * with `RECONCILIATION_EXCEPTION_CREATED` in the same transaction. Nothing else changes.
 */
export async function openUnlinkedItem(
  runtime: CommerceRuntime,
  tx: Transaction,
  intent: ProviderCallIntent,
  kind: ReconciliationKind,
  options: {
    readonly actor: CommerceEventActor;
    readonly fact?: PaymentProviderFact | null;
    readonly providerEventId?: string;
  },
): Promise<string> {
  // as in `openReconciliation`
  if (intent.providerOperation === 'refund') {
    await runtime.payments.lockPayment(tx, intent.paymentId);
  }
  if (kind === 'PROVIDER_ANSWER_CONFLICT' && options.providerEventId === undefined) {
    // re-review MINOR-B: two advances prepared while the intent was open (the after-commit step and a
    // staff READ) each compare once the webhook applied it; the caller holds the intent's lock, so
    // the second finds the first one's item here and opens none
    const open = await runtime.reconciliation.findOpenItemOfOperation(tx, intent.operationId, kind);
    if (open !== undefined) return open;
  }
  const item = await runtime.reconciliation.createReconciliationItem(tx, {
    id: runtime.newId(),
    kind,
    paymentId: intent.paymentId,
    ...(options.providerEventId === undefined ? {} : { providerEventId: options.providerEventId }),
    difference: differenceOf(intent, options.fact ?? null),
    detectedAt: runtime.clock(),
  });
  await runtime.reconciliation.recordItemOperation(tx, item.id, intent.operationId);
  await handOver(runtime, tx, intent.command, [], options.actor, [
    { kind: 'RECONCILIATION_ITEM_OPENED', reconciliationItemId: item.id },
  ]);
  return item.id;
}

/**
 * FIX-COM-004 Part 2 review MAJOR-1, MAJOR-2 (lead ruling 2026-11-28; ADR-0019 PC-9): a fact about an
 * intent already APPLIED is compared, never applied. The rule runs in `COMPARE` mode and writes
 * nothing: `ALREADY_APPLIED` when it agrees with what Commerce recorded; anything else (the rule would
 * move something, refuses, or the fact is unknown or needs a person) opens one unlinked item for a
 * person, `PROVIDER_ANSWER_CONFLICT` (`PROVIDER_OUTCOME_UNKNOWN` for an unknown fact). Returns the
 * item's id, or `ALREADY_APPLIED`.
 */
export async function compareWithApplied(
  runtime: CommerceRuntime,
  tx: Transaction,
  intent: ProviderCallIntent,
  fact: PaymentProviderFact,
  source: FactSource,
  options: { readonly actor: CommerceEventActor; readonly providerEventId?: string },
): Promise<'ALREADY_APPLIED' | { readonly itemId: string }> {
  const item = async (kind: 'PROVIDER_ANSWER_CONFLICT' | 'PROVIDER_OUTCOME_UNKNOWN') => ({
    itemId: await openUnlinkedItem(runtime, tx, intent, kind, { ...options, fact }),
  });
  if (fact.outcome === 'UNKNOWN') return item('PROVIDER_OUTCOME_UNKNOWN');
  if (fact.needsConfirmation) {
    // G-COM-005-12: news about a lost call that repeats what a person confirmed needs nobody again
    return (await repeatsConfirmedRead(tx, intent, fact))
      ? 'ALREADY_APPLIED'
      : item('PROVIDER_ANSWER_CONFLICT');
  }
  let compared;
  try {
    compared = await applyFact(runtime, tx, intent, fact, { source }, 'COMPARE');
  } catch (error) {
    if (asksReconciliation(error)) return item('PROVIDER_ANSWER_CONFLICT');
    throw error;
  }
  return compared === 'ALREADY_APPLIED' ? 'ALREADY_APPLIED' : item('PROVIDER_ANSWER_CONFLICT');
}

/** Resolves an open reconciliation item by the person whose action settled it (OD-W6-25 A). */
export async function closeItem(
  runtime: CommerceRuntime,
  tx: Transaction,
  itemId: string,
  userId: string,
): Promise<void> {
  const item = await runtime.reconciliation.loadReconciliationItem(tx, itemId);
  if (item?.status !== 'OPEN') return;
  await runtime.reconciliation.resolveReconciliationItem(tx, {
    id: item.id,
    version: item.version,
    resolvedByUserId: userId,
    resolvedAt: runtime.clock(),
  });
  if (item.kind === 'PROVIDER_ANSWER_CONFLICT' && item.paymentId !== null) {
    await keepFoundRefundsShown(runtime, tx, item.paymentId, { type: 'user', id: userId });
  }
}

/**
 * FR-10: a refund that was recorded without a request, and that is said to have failed, always has an open alert under
 * the request that was asked about when it was found. So has one whose record was taken back and that is called paid
 * once more (G-COM-005-42). What settles another doubt of the payment, a hold that was
 * said to be charged for one, closes the alerts about that; it says nothing about this refund, and nothing else
 * would show it. The caller holds the payment's lock.
 */
async function keepFoundRefundsShown(
  runtime: CommerceRuntime,
  tx: Transaction,
  paymentId: string,
  actor: CommerceEventActor,
): Promise<void> {
  const payment = await runtime.payments.loadPayment(tx, paymentId);
  if (payment === undefined) return;
  const inDoubt = [
    ...(await foundRefundsSaidFailed(runtime, tx, payment)),
    ...(await runtime.providerEvents.listPaidOnceMore(tx, paymentId)),
  ];
  for (const { operationId } of inDoubt) {
    const intent = await runtime.intents.loadIntent(tx, operationId);
    // an open one is found, and no second one is opened
    if (intent !== undefined) {
      await openUnlinkedItem(runtime, tx, intent, 'PROVIDER_ANSWER_CONFLICT', { actor });
    }
  }
}

/** A decided charge was made: the case is decided, so the person who confirmed it closes its item. */
async function closeKeptHold(
  runtime: CommerceRuntime,
  tx: Transaction,
  intent: ProviderCallIntent,
): Promise<void> {
  if (intent.keptHoldDecisionId === null || intent.askedByUserId === null) return;
  const items = await runtime.reconciliation.listReconciliationItemsForPayment(
    tx,
    intent.paymentId,
  );
  for (const item of items) {
    if (item.kind === KEPT_HOLD_ITEM) await closeItem(runtime, tx, item.id, intent.askedByUserId);
  }
}

/** How the fact reached Commerce, and who confirmed it when it settled a lost answer. */
export interface Application {
  readonly source: FactSource;
  /** ADR-0019 PC-5a option B: the staff member confirming a fact that settles a lost answer. */
  readonly confirmer?: { readonly kind: 'PERSON'; readonly userId: string };
  /** A refund that two people settle (G-COM-005-17): the kept read, and who asked for it. */
  readonly refundRead?: { readonly id: string; readonly readByUserId: string };
}

/** What an application of a provider fact wrote: its moves and its non-move facts (FIX-COM-004 D-3). */
export interface AppliedChange {
  readonly transitions: readonly TransitionRecord[];
  readonly facts: readonly CommerceFact[];
}

const changeOf = (
  transitions: readonly TransitionRecord[],
  facts: readonly CommerceFact[],
): AppliedChange => Object.freeze({ transitions, facts });

function authorizationFact(
  paymentId: string,
  saved: { readonly authorization: PaymentAuthorization },
): CommerceFact {
  return {
    kind: 'AUTHORIZATION_CONFIRMED',
    paymentId,
    paymentAuthorizationId: saved.authorization.id,
  };
}

/**
 * Applies a provider fact to the intent's payment through the FIX-COM-003 operation of its command,
 * in the caller's transaction: the root, then its children; the minted change saved first, then each
 * child under the version the save returned (D-22). Returns the transition records, or
 * `ALREADY_APPLIED` (nothing written). A rule refusal propagates (the caller maps it).
 */
export async function applyFact(
  runtime: CommerceRuntime,
  tx: Transaction,
  intent: ProviderCallIntent,
  fact: PaymentProviderFact,
  how: Application,
  /**
   * FIX-COM-004 Part 2 review MAJOR-1, MAJOR-2: `COMPARE` runs the rule and writes nothing, for an
   * intent already applied: `ALREADY_APPLIED` when the fact agrees with what is recorded, `DIFFERS`
   * when the rule would move anything. A rule refusal propagates as in `APPLY`.
   */
  mode: 'APPLY' | 'COMPARE' = 'APPLY',
): Promise<'ALREADY_APPLIED' | 'DIFFERS' | AppliedChange> {
  const compare = mode === 'COMPARE';
  const payment = await runtime.payments.loadPayment(tx, intent.paymentId);
  if (payment === undefined) throw new Error('applyFact: the intent names no payment');
  const authorizations = await runtime.payments.listAuthorizations(tx, payment.id);
  const appliedAt = runtime.clock();
  // G-COM-005-44: a person may confirm a hold long after it was made. How long it stands counts from its request
  // then, by Fixora's own clock (D-26), so that an old hold never seems chargeable for a week more
  const heldSince = how.source.kind === 'RECONCILIATION' ? intent.askedAt : appliedAt;
  const evidence = { evidence: fact, source: how.source };
  const confirmation = {
    askedUnder: intent.operationId,
    ...(how.confirmer === undefined ? {} : { confirmer: how.confirmer }),
  };
  const approvedPrice =
    intent.scopeVersionId === null
      ? undefined
      : { scopeVersionId: intent.scopeVersionId, amount: intent.amount };
  switch (intent.providerOperation) {
    case 'authorize': {
      if (approvedPrice === undefined) throw new Error('applyFact: no scope version on the intent');
      if (fact.outcome === 'DECLINED') {
        const declined = failAuthorization(payment, { fact: evidence, ...confirmation });
        if (declined.outcome === 'ALREADY_APPLIED') return 'ALREADY_APPLIED';
        if (compare) return 'DIFFERS';
        await runtime.payments.savePayment(tx, declined.change);
        return changeOf(declined.transitions, []);
      }
      const held = confirmAuthorization(payment, {
        approvedPrice,
        authorizations,
        fact: evidence,
        appliedAt: heldSince,
        ...confirmation,
      });
      if (held.outcome === 'ALREADY_APPLIED') return 'ALREADY_APPLIED';
      if (compare) return 'DIFFERS';
      const saved = await runtime.payments.savePayment(tx, held.change);
      const hold = await runtime.payments.appendAuthorization(
        tx,
        payment.id,
        saved.version,
        held.authorization,
      );
      return changeOf(held.transitions, [authorizationFact(payment.id, hold)]);
    }
    case 'adjustAuthorization': {
      if (approvedPrice === undefined) throw new Error('applyFact: no scope version on the intent');
      // FIX-COM-003 D-7: a declined raise writes nothing and the earlier hold stands
      if (fact.outcome === 'DECLINED') {
        if (!compare) return changeOf([], []);
        // review MINOR-2 and re-review: a decline agrees with an intent whose OWN call raised
        // nothing, and disagrees with one whose call answered success or whose step a confirmed
        // webhook applied. Tied to this operation, never to a hold of the same scope version and
        // price, which a later intent may have raised (a raise keeps the first hold's reference)
        const call = await readPaymentCall(tx, intent.operationId);
        const raisedHere =
          call?.status === 'SUCCEEDED' ||
          (await runtime.providerEvents.hasAppliedConfirmation(tx, intent.operationId));
        return raisedHere ? 'DIFFERS' : 'ALREADY_APPLIED';
      }
      const raised = confirmAuthorizationAdjustment(payment, {
        authorizations,
        approvedPrice,
        fact: evidence,
        appliedAt,
        ...confirmation,
      });
      if (raised.outcome === 'ALREADY_APPLIED') return 'ALREADY_APPLIED';
      if (compare) return 'DIFFERS';
      const saved = await runtime.payments.savePayment(tx, raised.change);
      const hold = await runtime.payments.appendAuthorization(
        tx,
        payment.id,
        saved.version,
        raised.authorization,
      );
      return changeOf(raised.transitions, [authorizationFact(payment.id, hold)]);
    }
    case 'replaceAuthorization': {
      if (approvedPrice === undefined || intent.paymentAuthorizationId === null) {
        throw new Error(
          'applyFact: a request for a new hold without its price or its earlier hold',
        );
      }
      // declined: nothing is written and the earlier hold stands (`applyEstablished` tells a person)
      if (fact.outcome === 'DECLINED') return compare ? 'DIFFERS' : changeOf([], []);
      const replacement = confirmAuthorizationReplacement(payment, {
        authorizations,
        approvedPrice,
        replacedAuthorizationId: intent.paymentAuthorizationId,
        fact: evidence,
        appliedAt: heldSince,
        ...confirmation,
      });
      if (replacement.outcome === 'ALREADY_APPLIED') return 'ALREADY_APPLIED';
      if (compare) return 'DIFFERS';
      const saved = await runtime.payments.savePayment(tx, replacement.change);
      const hold = await runtime.payments.appendAuthorization(
        tx,
        payment.id,
        saved.version,
        replacement.authorization,
      );
      // ADR-0023 RH-12: the order to free the earlier hold is recorded with the new one, once for each hold.
      // The regular check of the card holds sends it (`createReleaseHoldsSweep`)
      await runtime.intents.recordIntent(tx, {
        operationId: runtime.newId(),
        paymentId: payment.id,
        command: 'ReleaseReplacedHold',
        amount: replacement.replaced.amount,
        paymentAuthorizationId: replacement.replaced.id,
        askedByUserId: null,
        askedAt: appliedAt,
      });
      return changeOf(replacement.transitions, [authorizationFact(payment.id, hold)]);
    }
    case 'capture': {
      const fee = intent.feePolicy;
      if (fee === null) throw new Error('applyFact: a capture intent without its fee policy');
      const captures = await runtime.payments.listCaptures(tx, payment.id);
      const captured = confirmCapture(payment, {
        authorizations,
        captures,
        fact: evidence,
        appliedAt,
        ...confirmation,
        // a decided charge of a kept hold takes the amount two people decided, not the whole hold
        ...(intent.keptHoldDecisionId === null ? {} : { decidedAmount: intent.amount }),
      });
      if (captured.outcome === 'ALREADY_APPLIED') return 'ALREADY_APPLIED';
      if (compare) return 'DIFFERS';
      const saved = await runtime.payments.savePayment(tx, captured.change);
      const recorded = await runtime.payments.recordCapture(
        tx,
        payment.id,
        saved.version,
        captured.capture,
      );
      // Commerce section 14 (OD-W6-05): the split from exactly the policy version the ask took
      await runtime.payments.recordFeeSplit(tx, payment.id, recorded.rootVersion, {
        paymentCaptureId: recorded.capture.id,
        paymentAuthorizationId: captured.hold.paymentAuthorizationId,
        scopeVersionId: captured.hold.scopeVersionId,
        basis: captured.hold.amount,
        rate: fee.rate,
        policyName: fee.policyName,
        policyVersion: fee.policyVersion,
        computedAt: appliedAt,
        keptHoldDecisionId: intent.keptHoldDecisionId,
      });
      await closeKeptHold(runtime, tx, intent);
      return changeOf(captured.transitions, [
        { kind: 'CAPTURE_CONFIRMED', paymentId: payment.id, paymentCaptureId: recorded.capture.id },
      ]);
    }
    case 'refund': {
      if (intent.refundId === null)
        throw new Error('applyFact: a refund intent without its refund');
      const captures = await runtime.payments.listCaptures(tx, payment.id);
      const refunds = await runtime.payments.listRefunds(tx, payment.id);
      const completed = completeRefund(payment, {
        captures,
        refunds,
        refundId: intent.refundId,
        fact: evidence,
        appliedAt,
        confirmedByTwo: how.refundRead !== undefined,
        ...confirmation,
        recordedCharge: (await runtime.keptHolds.recordedChargeJob(tx, payment.id)) !== null,
      });
      if (completed.outcome === 'ALREADY_APPLIED') return 'ALREADY_APPLIED';
      if (compare) return 'DIFFERS';
      const saved = await runtime.payments.savePayment(tx, completed.change);
      if (how.refundRead !== undefined && how.confirmer !== undefined && fact.amount !== null) {
        await runtime.payments.recordRefundConfirmation(tx, payment.id, {
          refundId: intent.refundId,
          providerReadId: how.refundRead.id,
          readByUserId: how.refundRead.readByUserId,
          confirmedByUserId: how.confirmer.userId,
          amount: fact.amount,
        });
      }
      await runtime.payments.completeRefund(tx, payment.id, saved.version, completed.completion);
      return changeOf(completed.transitions, [
        {
          kind: 'REFUND_COMPLETED',
          paymentId: payment.id,
          refundId: completed.completion.refundId,
        },
      ]);
    }
    case 'releaseAuthorization': {
      if (isReplacedHoldRelease(intent)) {
        if (intent.paymentAuthorizationId === null) {
          throw new Error('applyFact: a release of a replaced hold without the hold');
        }
        confirmReplacedHoldRelease(payment, {
          authorizations,
          replacedAuthorizationId: intent.paymentAuthorizationId,
          chargedReference:
            (await runtime.payments.listCaptures(tx, payment.id))[0]?.providerReference ?? null,
          fact: evidence,
          ...confirmation,
        });
        // the payment does not move: the answer to the request is all there is to record
        return compare ? 'ALREADY_APPLIED' : changeOf([], []);
      }
      const released = confirmAuthorizationRelease(payment, {
        authorizations,
        fact: evidence,
        ...confirmation,
      });
      if (released.outcome === 'ALREADY_APPLIED') return 'ALREADY_APPLIED';
      if (compare) return 'DIFFERS';
      await runtime.payments.savePayment(tx, released.change);
      // no fee: nothing was charged and ADR-0023 names none
      return changeOf(released.transitions, []);
    }
  }
}

/**
 * Who runs an advance and what it may do (FIX-COM-004 D-5 to D-7): the actor of every event, item
 * and audit row it writes (the after-commit step's `commerce.provider-answer`, the sweep's
 * `commerce.reconcile-payments`, or the confirming person), the person whose READ asked for it, and
 * whether a person may send the call again.
 */
export interface AdvanceRun {
  readonly actor: CommerceEventActor;
  readonly resolverUserId?: string;
  readonly canResend?: boolean;
  /**
   * The sweep (review MAJOR-2): a call the provider reported PENDING and that nothing settled past
   * the margin goes to a person as an unknown outcome instead of waiting with no item.
   */
  readonly recordOnly?: boolean;
}

/**
 * What a call's outcome does to an intent resolved meanwhile (FIX-COM-004 Part 2, P2-D6 and the
 * review rounds), under the intent's lock the caller holds: a conflict the payments package reported,
 * a rejection, or an answer that disagrees with what a webhook applied opens one item for a person;
 * everything else changes nothing. Exported for the tests of two advances in either order.
 */
export async function answerOnResolvedIntent(
  runtime: CommerceRuntime,
  tx: Transaction,
  intent: ProviderCallIntent,
  outcome: CallOutcome,
  run: AdvanceRun,
): Promise<void> {
  // G-COM-002-13: marked with what is done about it; an answer another advance or the sweep compared
  // is not compared again, so an item a person closed meanwhile stays closed
  if (
    outcome.kind === 'RESULT' &&
    (await markAnswerCompared(tx, intent.operationId, outcome)) === 'SEEN'
  ) {
    return;
  }
  await compareOnResolvedIntent(runtime, tx, intent, outcome, run);
}

/** The comparison itself; the caller holds the intent's lock and has marked the answer. True when an item tells a person. */
export async function compareOnResolvedIntent(
  runtime: CommerceRuntime,
  tx: Transaction,
  intent: ProviderCallIntent,
  outcome: CallOutcome,
  run: AdvanceRun,
): Promise<boolean> {
  const recorded = await isStepRecorded(runtime, tx, intent);
  const said = outcome.kind === 'RESULT' ? outcome.result : undefined;
  if (
    !recorded &&
    said?.status === 'SUCCEEDED' &&
    isCaptureAttempt(intent) &&
    (await isAnswerSetAside(runtime, tx, intent))
  ) {
    return false;
  }
  if (
    recorded &&
    intent.resolution === 'RECONCILIATION' &&
    said?.status === 'SUCCEEDED' &&
    said.fact?.origin.kind === 'PROVIDER_RESPONSE'
  ) {
    // G-COM-005-13: a person recorded this refund from the provider's own record. The call's late
    // "succeeded" is compared with it alone, not with the decline that ended the request before: one
    // that agrees opens nothing
    const compared = await compareWithApplied(
      runtime,
      tx,
      intent,
      said.fact,
      { kind: 'PROVIDER_RESPONSE', operationId: said.fact.origin.operationId },
      { actor: run.actor },
    );
    return compared !== 'ALREADY_APPLIED';
  } else if (outcome.kind === 'RESULT' && outcome.conflict) {
    // FIX-COM-004 Part 2 (P2-D6; ADR-0019 PC-5a, PC-9): the answer disagrees with a settlement the
    // call record received meanwhile (an early webhook, a bound read); nothing picks one of the
    // two, a person reconciles them. This holds for an intent resolved RECONCILIATION too: its own
    // item is about another cause, so the disagreement gets an item of its own
    await openUnlinkedItem(runtime, tx, intent, 'PROVIDER_ANSWER_CONFLICT', {
      actor: run.actor,
      fact: 'fact' in outcome.result ? outcome.result.fact : null,
    });
    return true;
  } else if (
    outcome.kind === 'RESULT' &&
    (await contradictsReportedDecline(runtime, tx, intent, outcome.result))
  ) {
    await openUnlinkedItem(runtime, tx, intent, 'PROVIDER_ANSWER_CONFLICT', {
      actor: run.actor,
      fact: 'fact' in outcome.result ? outcome.result.fact : null,
    });
    return true;
  } else if (
    !recorded &&
    isCaptureAttempt(intent) &&
    intent.resolution === 'RECONCILIATION' &&
    said?.status === 'SUCCEEDED' &&
    said.fact?.origin.kind === 'PROVIDER_RESPONSE' &&
    !said.fact.needsConfirmation
  ) {
    // the charge stalled, a person looked and its request was closed, and now it says that it worked. The money
    // moved and nothing here shows it, so a person is told (G-HO-013-H5-1)
    await openUnlinkedItem(runtime, tx, intent, 'PROVIDER_ANSWER_CONFLICT', {
      actor: run.actor,
      fact: said.fact,
    });
    return true;
  } else if (recorded && outcome.kind === 'RESULT' && outcome.result.status === 'NOT_APPLIED') {
    // re-review MINOR-A: the provider says it did not process a call whose step a webhook already
    // applied: a real disagreement (PENDING and UNKNOWN say nothing against it and stay quiet)
    await openUnlinkedItem(runtime, tx, intent, 'PROVIDER_ANSWER_CONFLICT', {
      actor: run.actor,
    });
    return true;
  } else if (
    recorded &&
    outcome.kind === 'RESULT' &&
    (outcome.result.status === 'SUCCEEDED' || outcome.result.status === 'DECLINED') &&
    outcome.result.fact !== null &&
    outcome.result.fact.origin.kind === 'PROVIDER_RESPONSE' &&
    !outcome.result.fact.needsConfirmation
  ) {
    // review MAJOR-1: the intent was applied meanwhile from a webhook (in the receipt's
    // transaction) and the call record was not yet settled, or its after-commit settlement was
    // lost: the call's own answer is compared with what was applied. A replay of a record a person
    // confirmed (it needs a person) is that confirmation's own record and is not compared again
    const origin = outcome.result.fact.origin;
    const compared = await compareWithApplied(
      runtime,
      tx,
      intent,
      outcome.result.fact,
      { kind: 'PROVIDER_RESPONSE', operationId: origin.operationId },
      { actor: run.actor },
    );
    return compared !== 'ALREADY_APPLIED';
  }
  return false;
}

/**
 * G-COM-002-14: whether the call's own late answer says something against a decline that was reported
 * about it and that ended the request before the call record was settled. "Succeeded" does, whatever
 * became of the request (`compareWithApplied` covers an applied one). "Pending" does only when it
 * names another reference than the report: about the same one it is news arriving out of order.
 */
async function contradictsReportedDecline(
  runtime: CommerceRuntime,
  tx: Transaction,
  intent: ProviderCallIntent,
  result: PaymentCallResult,
): Promise<boolean> {
  if (result.status === 'SUCCEEDED') {
    return (
      intent.resolution === 'RECONCILIATION' &&
      result.fact?.origin.kind === 'PROVIDER_RESPONSE' &&
      !result.fact.needsConfirmation &&
      (await runtime.providerEvents.reportedDeclineReferences(tx, intent.operationId)).length > 0
    );
  }
  if (result.status !== 'PENDING') return false;
  const named = await runtime.providerEvents.reportedDeclineReferences(tx, intent.operationId);
  return named.some((reference) => reference !== null && reference !== result.providerReference);
}

/**
 * Applies what the call answered (plan D-4), in the caller's transaction. A write conflict
 * propagates, so the caller re-reads and runs this again (once), then opens an item.
 */
export async function applyOutcome(
  runtime: CommerceRuntime,
  tx: Transaction,
  operationId: string,
  outcome: CallOutcome,
  run: AdvanceRun,
): Promise<AdvanceOutcome> {
  const intent = await runtime.intents.lockIntent(tx, operationId);
  if (intent === undefined) throw new Error('advance: the intent vanished');
  if (intent.resolution !== null) {
    await answerOnResolvedIntent(runtime, tx, intent, outcome, run);
    return Object.freeze({ kind: 'RESOLVED', resolution: intent.resolution });
  }
  // G-COM-002-13: marked in the transaction that applies the answer or hands it to a person
  if (outcome.kind === 'RESULT') await markAnswerCompared(tx, operationId, outcome);
  const actor = run.actor;
  if (outcome.kind === 'MISMATCH') {
    return openReconciliation(runtime, tx, intent, 'PROVIDER_CALL_MISMATCH', {
      resolve: true,
      actor,
    });
  }
  if (outcome.kind === 'IN_PROGRESS')
    return Object.freeze({ kind: 'WAITING', reason: 'IN_PROGRESS' });
  if (outcome.kind === 'RECONCILE') {
    return openReconciliation(runtime, tx, intent, 'PROVIDER_OUTCOME_UNKNOWN', {
      resolve: false,
      fact: unknownFact(outcome.result),
      actor,
    });
  }
  if (outcome.conflict) {
    // ADR-0019 PC-9 fallback: the answer disagrees with a settlement the record received meanwhile
    return openReconciliation(runtime, tx, intent, 'PROVIDER_ANSWER_CONFLICT', {
      resolve: true,
      actor,
    });
  }
  const applied = await applyResult(runtime, tx, intent, outcome.result, undefined, run);
  await showSentTwice(runtime, tx, operationId, actor);
  return applied;
}

/**
 * G-COM-002-14 (review of #803, MEDIUM 3): a hold, raise or refund whose second attempt was declined
 * holds back the next one, because that answer says nothing about the first attempt. A person is told
 * at once, unless an item about it is open already.
 */
async function showSentTwice(
  runtime: CommerceRuntime,
  tx: Transaction,
  operationId: string,
  actor: CommerceEventActor,
): Promise<void> {
  const intent = await runtime.intents.loadIntent(tx, operationId);
  if (intent === undefined || intent.providerOperation === 'capture') return;
  if (intent.resolution === null) return;
  const call = await readPaymentCallStanding(tx, operationId);
  if (call?.ownAnswer !== 'DECLINED' || call.attempts === 1) return;
  const items = await runtime.reconciliation.listItemsOfOperation(tx, operationId);
  if (items.some((item) => item.status === 'OPEN')) return;
  await openUnlinkedItem(runtime, tx, intent, 'PROVIDER_OUTCOME_UNKNOWN', { actor });
}

function unknownFact(result: PaymentCallResult): PaymentProviderFact | null {
  return result.status === 'UNKNOWN' ? result.fact : null;
}

/**
 * The recorded result of the intent's call, applied (plan D-4, D-6). `how` is absent for a fact that
 * must need no person (the advance); a confirmation passes the reconciliation source and the staff
 * confirmer.
 */
export async function applyResult(
  runtime: CommerceRuntime,
  tx: Transaction,
  intent: ProviderCallIntent,
  result: PaymentCallResult,
  how: Application | undefined,
  run: AdvanceRun,
): Promise<AdvanceOutcome> {
  const actor = run.actor;
  switch (result.status) {
    case 'PENDING':
      if (run.recordOnly === true) {
        return openReconciliation(runtime, tx, intent, 'PROVIDER_OUTCOME_UNKNOWN', {
          resolve: false,
          actor,
        });
      }
      return Object.freeze({ kind: 'WAITING', reason: 'PENDING' });
    case 'NOT_APPLIED': {
      // G-COM-002-2: a hold the provider did not take ends its payment; the homeowner starts again
      const ended = await endIfUntaken(runtime, tx, intent, 'NOT_TAKEN', actor);
      if (ended !== undefined) return ended;
      // PROVIDER_UNAVAILABLE was not sent: a person may advance it again (the next attempt, PC-3);
      // PROVIDER_REJECTED was refused by the provider: a person decides what follows
      // G-COM-004-1: a release is asked once for a payment, and its request can always be built again, so one
      // that was not sent stays open for that person; closed, it could never be asked again
      return openReconciliation(runtime, tx, intent, 'PROVIDER_NOT_APPLIED', {
        // a new hold is never sent again: closed, it is out of the way and the payer can ask once more
        resolve:
          !(result.retryable && run.canResend === true) ||
          intent.providerOperation === 'replaceAuthorization',
        actor,
      });
    }
    case 'UNKNOWN':
      return openReconciliation(runtime, tx, intent, 'PROVIDER_OUTCOME_UNKNOWN', {
        resolve: false,
        fact: result.fact,
        actor,
      });
    case 'SUCCEEDED':
    case 'DECLINED':
      break;
  }
  const fact = result.fact;
  if (fact === null) throw new Error('advance: a money call answered without a fact');
  return applyEstablished(runtime, tx, intent, fact, how, run);
}

/**
 * The items of one hold were closed, and something still says that another hold of the payment was charged: a
 * person keeps an open item about that hold for as long as that lasts (`isLastSignOfChargedHold`).
 */
export async function keepItemOfNextHold(
  runtime: CommerceRuntime,
  tx: Transaction,
  payment: Payment,
  actor: CommerceEventActor,
): Promise<void> {
  for (const hold of await holdsSaidCharged(runtime, tx, payment)) {
    const about = hold.requests[0];
    if (about === undefined) continue;
    if ((await openItemsAboutHold(runtime, tx, payment, hold)).length > 0) continue;
    await openUnlinkedItem(runtime, tx, about, 'PROVIDER_ANSWER_CONFLICT', {
      actor,
    });
  }
}

/**
 * A confirmed or declined fact about the intent's open call, applied (plan D-4, D-6; FIX-COM-004
 * Part 2, P2-D5: the advance and the webhook recorder share it). `how` is absent for a call's own
 * answer; the recorder passes the `PROVIDER_EVENT` source after it has handed a fact that needs a
 * person to one itself; a confirmation passes the reconciliation source and the staff confirmer.
 */
export async function applyEstablished(
  runtime: CommerceRuntime,
  tx: Transaction,
  intent: ProviderCallIntent,
  fact: PaymentProviderFact,
  how: Application | undefined,
  run: AdvanceRun,
  providerEventId?: string,
): Promise<AdvanceOutcome> {
  const actor = run.actor;
  const about = providerEventId === undefined ? {} : { providerEventId };
  if (
    fact.needsConfirmation &&
    fact.outcome === 'CONFIRMED' &&
    intent.providerOperation === 'releaseAuthorization' &&
    (await isSaidChargedWhileFreed(runtime, tx, intent.paymentId))
  ) {
    // FIX-COM-005 box 4: found freed after a lost answer, and said to be charged. One person never settles
    // that: the request is closed, so the hold itself is read and a second person confirms what it shows
    return openReconciliation(runtime, tx, intent, 'CONFIRMATION_REQUIRED', {
      resolve: true,
      fact,
      actor,
      ...about,
    });
  }
  if (how === undefined && fact.needsConfirmation) {
    // ADR-0019 PC-5a option B: a fact that settles a lost answer waits for a named staff member
    return openReconciliation(runtime, tx, intent, 'CONFIRMATION_REQUIRED', {
      resolve: false,
      fact,
      actor,
      ...about,
    });
  }
  if (
    fact.outcome === 'DECLINED' &&
    (intent.providerOperation === 'capture' ||
      intent.providerOperation === 'refund' ||
      intent.providerOperation === 'replaceAuthorization' ||
      intent.providerOperation === 'releaseAuthorization')
  ) {
    // OD-COM-003-03: a declined capture or refund has no state; it reaches a person. So does a refused
    // release (ADR-0023 RH-6), and a declined new hold, because the approved work is then not covered
    return openReconciliation(runtime, tx, intent, 'PROVIDER_DECLINED', {
      resolve: true,
      fact,
      actor,
      ...about,
    });
  }
  const origin = fact.origin;
  const application: Application = how ?? {
    source:
      origin.kind === 'PROVIDER_RESPONSE'
        ? { kind: 'PROVIDER_RESPONSE', operationId: origin.operationId }
        : // never reached: a fact from an event or a read always needs a person here
          { kind: 'PROVIDER_RESPONSE', operationId: intent.operationId },
  };
  const before = await runtime.payments.loadPayment(tx, intent.paymentId);
  if (before === undefined) throw new Error('advance: the intent names no payment');
  if (
    how?.confirmer === undefined &&
    intent.providerOperation === 'refund' &&
    fact.providerReference !== null &&
    (await runtime.providerEvents.latestRefundDecline(tx, {
      provider: before.provider,
      providerReference: fact.providerReference,
    })) !== null
  ) {
    // the provider already reported that this very refund failed. A repeat under the same id gives the first
    // answer back unchanged, and a kept report may be looked at after a newer one, so "paid" may be older than
    // that: nothing is recorded, two people look
    return handToPersonBeside(runtime, tx, intent, 'PROVIDER_ANSWER_CONFLICT', {
      fact,
      actor,
      ...about,
    });
  }
  let applied;
  try {
    applied = await applyFact(runtime, tx, intent, fact, application);
  } catch (error) {
    if (isWriteConflict(error)) throw error;
    // review MINOR-2: in a person's CONFIRM an actor refusal is a refusal of that person, never a
    // fact refused: it propagates and the intent stays open for a permitted confirmer
    if (
      how !== undefined &&
      isAppError(error) &&
      error.code === COMMERCE_ACTOR_NOT_PERMITTED.code
    ) {
      throw error;
    }
    if (asksReconciliation(error)) {
      // FIX-COM-003 hand-off: a refusal on a provider path records the fact for a person
      return handToPersonBeside(runtime, tx, intent, 'PROVIDER_FACT_REFUSED', {
        fact,
        actor,
        ...about,
      });
    }
    throw error;
  }
  await runtime.intents.resolveIntent(tx, intent.operationId, {
    resolution: 'APPLIED',
    resolvedAt: runtime.clock(),
  });
  // the person who asked for this application (a READ or a CONFIRM) closes the item it settles
  const resolver = how?.confirmer?.userId ?? run.resolverUserId;
  // not when the call's own answer names one hold and something else another one: that one may stand (G-COM-005-51)
  const isAboutAnother =
    how?.confirmer === undefined &&
    makesHold(intent) &&
    (await isOtherHoldNamed(runtime, tx, before, intent));
  if (intent.reconciliationItemId !== null && resolver !== undefined && !isAboutAnother) {
    if (intent.providerOperation === 'refund') {
      await runtime.payments.lockPayment(tx, intent.paymentId);
    }
    await closeItem(runtime, tx, intent.reconciliationItemId, resolver);
    // the item may have told of another hold of the payment that was said to be charged
    if (intent.providerOperation === 'capture' || makesHold(intent)) {
      await keepItemOfNextHold(runtime, tx, await loadPayment(runtime, tx, before.id), actor);
    }
  }
  if (applied === 'ALREADY_APPLIED') return Object.freeze({ kind: 'ALREADY_APPLIED' });
  if (applied === 'DIFFERS') throw new Error('applyEstablished: an APPLY answered as a COMPARE');
  // one that was closed because this one had its place may be owed now (G-COM-005-50); the save locked the payment
  if (intent.providerOperation === 'refund') {
    await openOwedItems(runtime, tx, intent.paymentId, actor);
  }
  await handOver(runtime, tx, intent.command, applied.transitions, actor, applied.facts);
  if (how?.confirmer === undefined) {
    // FIX-COM-004 D-6 (G-COM-002-3): an answer applied with nobody confirming it is audited under
    // the system actor that ran the advance; a confirmation is the person's own audited command
    await auditAppliedAnswer(runtime, tx, intent, before, actor);
  }
  return Object.freeze({ kind: 'APPLIED', transitions: applied.transitions });
}

/** Closes the request with a person, under an item of this kind even when it has one of an earlier try. */
async function handToPersonBeside(
  runtime: CommerceRuntime,
  tx: Transaction,
  intent: ProviderCallIntent,
  kind: 'PROVIDER_FACT_REFUSED' | 'PROVIDER_ANSWER_CONFLICT',
  about: {
    readonly fact: PaymentProviderFact;
    readonly actor: CommerceEventActor;
    readonly providerEventId?: string;
  },
): Promise<AdvanceOutcome> {
  const linkedId = intent.reconciliationItemId;
  const linked =
    linkedId === null
      ? undefined
      : await runtime.reconciliation.loadReconciliationItem(tx, linkedId);
  const handed = await openReconciliation(runtime, tx, intent, kind, { resolve: true, ...about });
  if (linked === undefined || !UNTAKEN_ITEM_KINDS.has(linked.kind)) return handed;
  // G-COM-002-32: the request's one item is of an earlier try and says that the provider took
  // nothing. The provider now says that it did, so that gets an item of its own
  return Object.freeze({
    kind: 'RECONCILIATION',
    reconciliationKind: kind,
    reconciliationItemId: await openUnlinkedItem(runtime, tx, intent, kind, about),
    resolved: true,
  });
}

/** The items an ended request may already have: each says that nothing reached the provider. */
export const UNTAKEN_ITEM_KINDS: ReadonlySet<string> = new Set([
  'PROVIDER_NOT_APPLIED',
  'PROVIDER_CALL_NOT_SENT',
]);

/** The items of an ended refund that say it took nothing (G-COM-002-23). */
export const UNPAID_REFUND_ITEM_KINDS: ReadonlySet<string> = new Set([
  ...UNTAKEN_ITEM_KINDS,
  'PROVIDER_DECLINED',
  'WORK_ORDER_NOT_CHARGEABLE',
]);

/**
 * G-COM-002-2 (owner decision 2026-12-24, test money only): a request for a hold that clearly did
 * nothing at the provider ends its payment, so that the homeowner may enter a card again. In the
 * caller's transaction and under the intent's lock:
 *
 * - the call record must say so: answered as not taken, or never claimed at all. The intent is closed
 *   here, and the claim checks that it is open (`intentStillOpen`), so nothing is sent afterwards. An
 *   overlapping advance that claimed the call again is seen here, and the payment stays as it is;
 * - no provider report about the call is recorded, and no item of another kind is open on it: either
 *   one means the provider may know the call after all, and a person looks first;
 * - a person still gets the item, because Fixora could be wrong and a hold could sit on the card.
 *
 * `undefined`: the rule does not apply, nothing was written, and the caller goes on as before.
 */
async function endIfUntaken(
  runtime: CommerceRuntime,
  tx: Transaction,
  intent: ProviderCallIntent,
  basis: UntakenBasis,
  actor: CommerceEventActor,
): Promise<AdvanceOutcome | undefined> {
  if (intent.providerOperation !== 'authorize') return undefined;
  const recorded = await readPaymentCall(tx, intent.operationId);
  const untaken =
    basis === 'NEVER_SENT' ? recorded === undefined : recorded?.status === 'NOT_APPLIED';
  if (!untaken) return undefined;
  if (await runtime.providerEvents.hasReportOfCall(tx, intent.operationId)) return undefined;
  if (intent.reconciliationItemId !== null) {
    const item = await runtime.reconciliation.loadReconciliationItem(
      tx,
      intent.reconciliationItemId,
    );
    if (item === undefined || !UNTAKEN_ITEM_KINDS.has(item.kind)) return undefined;
  }
  const before = await runtime.payments.loadPayment(tx, intent.paymentId);
  if (before?.state !== 'AUTHORIZATION_PENDING') return undefined;
  const ended = endUntakenAuthorization(before, { basis });
  const opened = await openReconciliation(
    runtime,
    tx,
    intent,
    basis === 'NEVER_SENT' ? 'PROVIDER_CALL_NOT_SENT' : 'PROVIDER_NOT_APPLIED',
    { resolve: true, actor },
  );
  await runtime.payments.savePayment(tx, ended.change);
  await handOver(runtime, tx, intent.command, ended.transitions, actor);
  await auditAppliedAnswer(runtime, tx, intent, before, actor);
  return opened;
}

/** One audit row per applied answer (D-6): ids, states and versions only. */
export async function auditAppliedAnswer(
  runtime: CommerceRuntime,
  tx: Transaction,
  intent: ProviderCallIntent,
  before: Payment,
  actor: CommerceEventActor,
): Promise<void> {
  const after = await runtime.payments.loadPayment(tx, intent.paymentId);
  if (after === undefined) throw new Error('advance: the payment vanished');
  await runtime.audit(tx, {
    actor: { type: actor.type, id: actor.id },
    action: 'payment.provider-answer.apply',
    resource: { type: 'payment', id: intent.paymentId },
    before: { state: before.state, version: before.version },
    after: {
      state: after.state,
      version: after.version,
      operation_id: intent.operationId,
      command: intent.command,
      // ADR-0023 RH-9: whether the hold had ended by itself before Fixora's call; null when not known
      ...(intent.providerOperation === 'releaseAuthorization'
        ? { hold_already_ended: await holdHadEnded(tx, intent.operationId) }
        : {}),
    },
  });
}

async function holdHadEnded(tx: Transaction, operationId: string): Promise<boolean | null> {
  const call = await readPaymentCall(tx, operationId);
  return call?.status === 'SUCCEEDED' ? (call.holdAlreadyEnded ?? null) : null;
}

/** The intent as a call to make, or its resolution when it is resolved already. */
async function prepare(
  runtime: CommerceRuntime,
  tx: Transaction,
  operationId: string,
  paymentMethodReference: string | undefined,
): Promise<
  | { readonly kind: 'RESOLVED'; readonly resolution: 'APPLIED' | 'RECONCILIATION' }
  | {
      readonly kind: 'CALL';
      readonly request: PaymentCallRequest;
      readonly provider: string;
      readonly workOrderId: string;
      /** The request carries out a staff decision about a kept hold (FIX-COM-005 box 4). */
      readonly decided: boolean;
      /** It frees a replaced hold (ADR-0023 RH-12), so the job is not asked about. */
      readonly freesReplaced: boolean;
    }
  | { readonly kind: 'RECORD'; readonly provider: string }
> {
  const intent = await runtime.intents.loadIntent(tx, operationId);
  if (intent === undefined) throw new TypeError('advancePaymentIntent: no intent under this id');
  if (intent.resolution !== null) return { kind: 'RESOLVED', resolution: intent.resolution };
  const payment = await runtime.payments.loadPayment(tx, intent.paymentId);
  if (payment === undefined) throw new Error('advancePaymentIntent: the intent names no payment');
  const request = await requestOf(runtime, tx, intent, payment, paymentMethodReference);
  return request === undefined
    ? { kind: 'RECORD', provider: payment.provider }
    : {
        kind: 'CALL',
        request,
        provider: payment.provider,
        workOrderId: payment.workOrderId,
        decided: intent.keptHoldDecisionId !== null,
        freesReplaced: isReplacedHoldRelease(intent),
      };
}

/**
 * What the call record says, as an orchestrator outcome (PC-8), when the request cannot be rebuilt.
 * FIX-COM-004 Part 3 (P3-D7; G-COM-004-4): a call still in flight within its lease is `IN_PROGRESS`
 * (the advance waits), not an unknown outcome for a person.
 */
/**
 * FIX-COM-006 P2-D3 (ADR-0021 SC-7): what a status read by operation id is narrowed by, each a
 * reference Commerce recorded: the payee's account at the provider (direct charges: the call was made
 * on it) and, for a refund, the captured payment it refunds; for a release, the hold. Absent rows give an empty scope, and a
 * provider that needs the account then refuses the read, so the call stays with a person (PC-5).
 */
export async function statusReadScopeOf(
  runtime: CommerceRuntime,
  tx: Transaction,
  operationId: string,
): Promise<StatusReadScope> {
  const intent = await runtime.intents.loadIntent(tx, operationId);
  if (intent === undefined) return {};
  const payment = await runtime.payments.loadPayment(tx, intent.paymentId);
  if (payment === undefined) return {};
  const payee = await runtime.payeeReferences.loadPayeeReference(
    tx,
    payment.payeeOrganizationId,
    payment.provider,
  );
  const capture =
    intent.providerOperation === 'refund'
      ? (await runtime.payments.listCaptures(tx, payment.id))[0]
      : undefined;
  // a release is read at the hold it ended (G-COM-004-1)
  const paymentReference =
    intent.providerOperation === 'releaseAuthorization'
      ? await holdReferenceOf(runtime, tx, intent)
      : capture?.providerReference;
  // a first or a new hold is looked for among the holds of its customer, a list that is read to its end (G-COM-002-16)
  const customer =
    intent.providerOperation === 'authorize' || intent.providerOperation === 'replaceAuthorization'
      ? await runtime.profiles.loadProfileReference(
          tx,
          payment.payerUserId,
          payment.provider,
          payment.payeeOrganizationId,
        )
      : undefined;
  return {
    ...(payee === undefined ? {} : { accountReference: payee.providerPayeeReference }),
    ...(paymentReference === undefined || paymentReference === null ? {} : { paymentReference }),
    ...(customer === undefined ? {} : { customerReference: customer.providerCustomerReference }),
  };
}

/** The call record as an outcome, without calling the provider; `undefined` when never claimed. */
export async function recordedOutcome(
  runtime: CommerceRuntime,
  operationId: string,
): Promise<CallOutcome | undefined> {
  const result = await requireDatabase(runtime).transaction(async (tx) => {
    const recorded = await readPaymentCall(tx, operationId);
    if (
      recorded?.status === 'UNKNOWN' &&
      recorded.code === null &&
      (await isPaymentCallInLease(tx, operationId))
    ) {
      return 'IN_LEASE' as const;
    }
    if (recorded === undefined) return undefined;
    // G-COM-002-13: the record does not show an answer that contradicts it
    return { recorded, conflict: (await readUncomparedAnswer(tx, operationId))?.conflict === true };
  });
  if (result === undefined) return undefined;
  if (result === 'IN_LEASE') return Object.freeze({ kind: 'IN_PROGRESS' });
  const { recorded, conflict } = result;
  if (recorded.status === 'UNKNOWN') return Object.freeze({ kind: 'RECONCILE', result: recorded });
  return Object.freeze({ kind: 'RESULT', result: recorded, replayed: true, conflict });
}

/**
 * Re-review N-1: immediately before a call is SENT (none recorded yet, or a re-send of one the
 * provider did not take), the work order must still be chargeable and its job not taken back from the
 * company (G-COM-002-22). Both are read through ports, outside any transaction; on `CANCELLED`,
 * `CLOSED` (OD-COM-004-01) or a job taken back nothing is sent and the intent is
 * handed to a person and closed (`WORK_ORDER_NOT_CHARGEABLE`); on an unknown or unreadable state, or
 * with no port composed, nothing is sent and the item stays open for a person (fail closed). A call
 * already recorded (answered, unclear, in flight) sends nothing, so its answer is still applied.
 * Never asked for a refund, which must always go through (G-COM-002-23).
 */
async function withholdIfNotChargeable(
  runtime: CommerceRuntime,
  operationId: string,
  workOrderId: string,
  run: AdvanceRun,
  decided: boolean,
): Promise<AdvanceOutcome | undefined> {
  const database = requireDatabase(runtime);
  if (await database.transaction((tx) => callRecordedSince(tx, operationId))) return undefined;
  const state = decided
    ? await mayStillChargeKeptHold(runtime, workOrderId)
    : await mayStillAskFor(runtime, workOrderId);
  if (state === 'CHARGEABLE') return undefined;
  if (state === 'WITHDRAW') return withdrawDecidedCharge(runtime, operationId, run);
  return database.transaction(async (tx) => {
    const intent = await runtime.intents.lockIntent(tx, operationId);
    if (intent === undefined) throw new Error('advance: the intent vanished');
    if (intent.resolution !== null) {
      return Object.freeze({ kind: 'RESOLVED' as const, resolution: intent.resolution });
    }
    // FIX-COM-002 P3-7: another advance of this intent claimed a call since the read above
    if (await callRecordedSince(tx, operationId)) return IN_PROGRESS_ELSEWHERE;
    return openReconciliation(runtime, tx, intent, 'WORK_ORDER_NOT_CHARGEABLE', {
      resolve: state === 'REFUSED' || intent.providerOperation === 'replaceAuthorization',
      actor: run.actor,
    });
  });
}

/**
 * The same moment for the decided charge of a kept hold (FIX-COM-005 box 4): the job must still have ended
 * with work started and not completed, with no problem report open. Once the work is completed the ordinary
 * charge wins, and once a problem report is open nothing is charged: the decision is taken back.
 */
async function mayStillChargeKeptHold(
  runtime: CommerceRuntime,
  workOrderId: string,
): Promise<'CHARGEABLE' | 'WITHDRAW' | 'UNKNOWN'> {
  try {
    const claims = await runtime.workOrderClaims?.openClaimState(workOrderId);
    const scope = await approvedScopeOf(runtime, workOrderId);
    const end = await jobEndOf(runtime, workOrderId);
    if (claims === 'OPEN' || end === 'COMPLETED_FIRST') return 'WITHDRAW';
    return claims === 'NONE' && scope?.workStart === 'STARTED' && end === 'WORK_MAY_HAVE_STARTED'
      ? 'CHARGEABLE'
      : 'UNKNOWN';
  } catch {
    return 'UNKNOWN';
  }
}

/**
 * Takes a decided charge back that the provider certainly never made: the request is closed as withdrawn,
 * the payment stands again where it stood, and the decision ends as overtaken. The item of the kept hold is
 * still open, so staff decide again or charge the completed work. In one transaction, under the request's
 * lock and then the payment's, as `withdrawRelease`.
 */
async function withdrawDecidedCharge(
  runtime: CommerceRuntime,
  operationId: string,
  run: AdvanceRun,
): Promise<AdvanceOutcome> {
  return requireDatabase(runtime).transaction(async (tx) => {
    const intent = await runtime.intents.lockIntent(tx, operationId);
    if (intent === undefined) throw new Error('advance: the intent vanished');
    if (intent.resolution !== null) {
      return Object.freeze({ kind: 'RESOLVED' as const, resolution: intent.resolution });
    }
    if (await callRecordedSince(tx, operationId)) return IN_PROGRESS_ELSEWHERE;
    const before = await runtime.payments.lockPayment(tx, intent.paymentId);
    if (
      before?.state !== 'CAPTURE_PENDING' ||
      !(await neverTaken(tx, operationId)) ||
      (await runtime.providerEvents.hasReportOfCall(tx, operationId))
    ) {
      return openReconciliation(runtime, tx, intent, 'WORK_ORDER_NOT_CHARGEABLE', {
        resolve: false,
        actor: run.actor,
      });
    }
    const others = await otherCaptureAttempts(runtime, tx, intent);
    const back = withdrawKeptHoldCharge(before, { chargeAskedBefore: others.length > 0 });
    const opened = await openReconciliation(runtime, tx, intent, 'WORK_ORDER_NOT_CHARGEABLE', {
      resolve: false,
      actor: run.actor,
    });
    await runtime.intents.withdrawIntent(tx, operationId, runtime.clock());
    await endDecisionOf(runtime, tx, intent, 'OVERTAKEN');
    const saved = await runtime.payments.savePayment(tx, back.change);
    await handOver(runtime, tx, intent.command, back.transitions, run.actor);
    await runtime.audit(tx, {
      actor: { type: run.actor.type, id: run.actor.id },
      action: 'payment.kept-hold.charge-taken-back',
      resource: { type: 'payment', id: before.id },
      before: { state: before.state, version: before.version },
      after: {
        state: saved.state,
        version: saved.version,
        operation_id: operationId,
        kept_hold_decision_id: intent.keptHoldDecisionId,
      },
    });
    return Object.freeze({ ...opened, resolved: true });
  });
}

/**
 * G-COM-004-1 step 3: the same moment for a release, the other way round. It is sent only while the job
 * is ended and no work was started, or staff decided to free it although work was (FIX-COM-005 box 4).
 * Otherwise nothing is sent and a person gets the item. Work that was
 * completed first is charged as usual, and work that was started, or may have been, is not given up by
 * Fixora itself, so in both cases the ask is taken back (`withdrawRelease`); else the
 * request stays open, so their READ asks everything again. When another domain cannot be read, nothing
 * is sent and nobody is told yet: the next run tries again, and the record-only sweep tells a person
 * about a release that is still not sent after its margin.
 */
async function withholdIfJobNotEnded(
  runtime: CommerceRuntime,
  operationId: string,
  workOrderId: string,
  run: AdvanceRun,
  decided: boolean,
): Promise<AdvanceOutcome | undefined> {
  const database = requireDatabase(runtime);
  if (await database.transaction((tx) => callRecordedSince(tx, operationId))) return undefined;
  let end;
  try {
    end = await jobEndOf(runtime, workOrderId);
  } catch (error) {
    if (isAppError(error)) return IN_PROGRESS_ELSEWHERE;
    throw error;
  }
  if (end === 'ENDED' || (decided && end === 'WORK_MAY_HAVE_STARTED')) return undefined;
  // a start of the work may still be on its way, so the next run asks again
  if (end === 'JUST_TAKEN_BACK') return IN_PROGRESS_ELSEWHERE;
  return end === 'COMPLETED_FIRST' || end === 'WORK_MAY_HAVE_STARTED'
    ? withdrawRelease(runtime, operationId, run)
    : releaseNotSent(runtime, operationId, run);
}

/**
 * The way back of a release that was never sent and never should be: the work was completed first, work
 * was started or may have been, or the card may have been charged. In one transaction, under the
 * request's lock and then the payment's, the request is closed and the payment stands again where it
 * stood before the ask, so staff can charge the work or settle the charge. A person gets the item and
 * closes it.
 *
 * Only while the provider certainly never freed the hold: the call was never made, or the provider itself
 * answered every attempt with "not done" (`neverTaken`), and no report is about this request. Anything else
 * leaves everything as it is. A claim commits its record under the same lock before it sends, so either it is
 * seen here, or it finds the request closed. `closedToo`: a request that ended because the provider refused it
 * is taken back as well (FIX-COM-005 box 4), for the staff member whose `READ` finds the work completed.
 */
async function withdrawRelease(
  runtime: CommerceRuntime,
  operationId: string,
  run: AdvanceRun,
  closedToo = false,
): Promise<AdvanceOutcome> {
  const withdrawn = await requireDatabase(runtime).transaction(async (tx) => {
    const intent = await runtime.intents.lockIntent(tx, operationId);
    if (intent === undefined) throw new Error('advance: the intent vanished');
    if (intent.resolution !== null && !(closedToo && intent.resolution === 'RECONCILIATION')) {
      return undefined;
    }
    if (!(await neverTaken(tx, operationId))) return undefined;
    if (await runtime.providerEvents.hasReportOfCall(tx, operationId)) return undefined;
    const before = await runtime.payments.lockPayment(tx, intent.paymentId);
    if (before?.state !== 'VOID_PENDING') return undefined;
    const intents = await runtime.intents.listIntentsForPayment(tx, intent.paymentId);
    const back = withdrawUnsentRelease(before, {
      chargeAsked: intents.some(isCaptureAttempt),
    });
    const opened = await openReconciliation(runtime, tx, intent, KEPT_HOLD_ITEM, {
      resolve: false,
      actor: run.actor,
    });
    await runtime.intents.withdrawIntent(tx, operationId, runtime.clock());
    await endDecisionOf(runtime, tx, intent, 'OVERTAKEN');
    // the request's one item may tell of an earlier try: the hold that stays gets an item of its own
    const items = await runtime.reconciliation.listReconciliationItemsForPayment(tx, before.id);
    if (!items.some((item) => item.kind === KEPT_HOLD_ITEM && item.status === 'OPEN')) {
      await openUnlinkedItem(runtime, tx, intent, KEPT_HOLD_ITEM, { actor: run.actor });
    }
    const saved = await runtime.payments.savePayment(tx, back.change);
    await handOver(runtime, tx, intent.command, back.transitions, run.actor);
    await runtime.audit(tx, {
      actor: { type: run.actor.type, id: run.actor.id },
      action: 'payment.hold-release.withdraw',
      resource: { type: 'payment', id: before.id },
      before: { state: before.state, version: before.version },
      after: { state: saved.state, version: saved.version, operation_id: operationId },
    });
    return Object.freeze({ ...opened, resolved: true });
  });
  return withdrawn ?? releaseNotSent(runtime, operationId, run);
}

/**
 * A person's `READ` of a release that the provider refused, while the work was completed after all or was
 * started: the request is taken back, so that staff charge the completed work at the agreed price or decide
 * about the hold. `undefined`: nothing to take back; the provider's record is asked instead.
 */
async function withdrawRefusedRelease(
  runtime: CommerceRuntime,
  operationId: string,
  run: AdvanceRun,
): Promise<AdvanceOutcome | undefined> {
  const found = await requireDatabase(runtime).transaction(async (tx) => {
    const intent = await runtime.intents.loadIntent(tx, operationId);
    if (intent?.providerOperation !== 'releaseAuthorization' || intent.withdrawnAt !== null) {
      return undefined;
    }
    // whatever became of the job, a replaced hold is freed
    if (isReplacedHoldRelease(intent)) {
      return undefined;
    }
    if (intent.resolution !== 'RECONCILIATION') return undefined;
    const payment = await runtime.payments.loadPayment(tx, intent.paymentId);
    if (payment?.state !== 'VOID_PENDING' || !(await neverTaken(tx, operationId))) return undefined;
    return { workOrderId: payment.workOrderId, decided: intent.keptHoldDecisionId !== null };
  });
  if (found === undefined) return undefined;
  let end;
  try {
    end = await jobEndOf(runtime, found.workOrderId);
  } catch (error) {
    if (isAppError(error)) return undefined;
    throw error;
  }
  const kept = end === 'COMPLETED_FIRST' || (end === 'WORK_MAY_HAVE_STARTED' && !found.decided);
  return kept ? withdrawRelease(runtime, operationId, run, true) : undefined;
}

/** Nothing was sent: the item for a person, with the request left open. */
async function releaseNotSent(
  runtime: CommerceRuntime,
  operationId: string,
  run: AdvanceRun,
): Promise<AdvanceOutcome> {
  return requireDatabase(runtime).transaction(async (tx) => {
    const intent = await runtime.intents.lockIntent(tx, operationId);
    if (intent === undefined) throw new Error('advance: the intent vanished');
    if (intent.resolution !== null) {
      return Object.freeze({ kind: 'RESOLVED' as const, resolution: intent.resolution });
    }
    if (await callRecordedSince(tx, operationId)) return IN_PROGRESS_ELSEWHERE;
    return openReconciliation(runtime, tx, intent, 'HOLD_NOT_RELEASED', {
      resolve: false,
      actor: run.actor,
    });
  });
}

/**
 * FIX-COM-002 P3-7 (the advance race; ADR-0019 PC-3, PC-5a): two advances of one intent may overlap
 * (the after-commit step and a replayed key). One may find the ask still sendable and send while the
 * other finds it no longer sendable and closes the intent as not sent; the sent call's answer then met
 * a resolved intent and was dropped, so money could move under an item saying "not sent". Two checks
 * close it, both under the intent's lock, against a claim that `callPaymentProvider` commits before
 * it sends:
 *
 * - the closing transaction re-reads the call record (`callRecordedSince`): a call recorded now, in
 *   flight or answered, keeps the intent open, writes nothing and waits for that call's answer;
 * - the sending advance's claim runs `intentStillOpen` in the claim's own transaction: an intent
 *   closed meanwhile rolls the claim back and nothing is sent (`SendWithheld`).
 *
 * The two lock the intent, so either the claim commits first (and the close sees it) or the close
 * commits first (and the claim's check throws).
 */
export class SendWithheld extends Error {
  constructor() {
    super('advance: the intent was resolved before its call was sent');
    this.name = 'SendWithheld';
  }
}

/** A waiting answer for the advance that found another advance's call in its way. */
export const IN_PROGRESS_ELSEWHERE: AdvanceOutcome = Object.freeze({
  kind: 'WAITING',
  reason: 'IN_PROGRESS',
});

/** True when a call is recorded that a send would not claim again: in flight, answered or unclear. */
export async function callRecordedSince(tx: Transaction, operationId: string): Promise<boolean> {
  const recorded = await readPaymentCall(tx, operationId);
  return recorded !== undefined && !(recorded.status === 'NOT_APPLIED' && recorded.retryable);
}

/** The claim's check (`beforeSend`): the intent, locked, must still be open. */
export function intentStillOpen(
  lock: (tx: Transaction) => Promise<{ readonly resolution: string | null } | undefined>,
): (tx: Transaction) => Promise<void> {
  return async (tx) => {
    const intent = await lock(tx);
    if (intent?.resolution !== null) throw new SendWithheld();
  };
}

/** Why a refund is not sent: the fixed codes of its audit row. */
export type RefundBlock =
  /** A dispute of the payment stops every refund. */
  | 'DISPUTE'
  /** The refund itself could leave, but whoever asked for it had dealt with the dispute. */
  | 'SAME_PERSON'
  /** The refund it replaces is not known to have failed any more. */
  | 'REPLACED_REFUND_IN_DOUBT'
  /** A record that money was given back another way waits for a second person (G-COM-005-40). */
  | 'OUTSIDE_RECORD_WAITING'
  /** With the other refunds it would give back more than was charged. */
  | 'EXCEEDS_CHARGE'
  /** A person dealt with news about another refund after this one was asked for. */
  | 'NEWS_SINCE_ASKED';

/**
 * A refund that must not be sent any more: since the staff member asked, something said that an earlier
 * one was paid (FIX-COM-005, plan F-8; G-COM-002-23), or that the payment is disputed (G-COM-002-26).
 */
export class RefundRetryBlocked extends Error {
  constructor(
    readonly by: RefundBlock,
    /** The request of the other refund that the news was about. */
    readonly aboutOperationId: string | null = null,
  ) {
    super('advance: the money may already have gone back, so this refund may not be sent');
    this.name = 'RefundRetryBlocked';
  }
}

/**
 * A second try of a declined charge, or the decided charge of a kept hold, that must not be sent
 * (FIX-COM-005, plan R-9 and box 4): since the staff member asked, something said that the card was charged,
 * or the hold reached the age at which the provider ends it.
 */
export class CaptureRetryBlocked extends Error {
  constructor() {
    super('advance: the declined charge may no longer be tried again');
    this.name = 'CaptureRetryBlocked';
  }
}

/**
 * The claim's check of a capture that follows others: under the payment's lock (after the intent's,
 * as everywhere), every earlier attempt is still proven declined, none was reported charged, and the
 * hold is younger than the provider's limit now, not only when the staff member pressed. A report that
 * names its attempt locks the payment before it is recorded, so it is either seen here or comes after
 * the claim. One that names only the hold joins no attempt; it locks the payment as well, before it is
 * committed, once Fixora knows whose hold it is (G-COM-005-24). The first charge asks the same with no attempt
 * before it, an ordinary one (G-COM-005-24) and the decided one of a kept hold (FIX-COM-005 box 4): a report of
 * a charge, or a dispute, that came since it was asked for stops it.
 */
async function earlierAttemptsStillDeclined(
  runtime: CommerceRuntime,
  tx: Transaction,
  operationId: string,
): Promise<void> {
  const intent = await runtime.intents.loadIntent(tx, operationId);
  if (intent === undefined || !isCaptureAttempt(intent)) return;
  const own = await runtime.payments.loadPayment(tx, intent.paymentId);
  if (own === undefined) throw new Error('advance: the intent names no payment');
  // G-COM-005-24: an ended payment of the same job was charged after all
  if (await isEndedPaymentCharged(runtime, tx, own)) throw new CaptureRetryBlocked();
  const earlier = await otherCaptureAttempts(runtime, tx, intent);
  const decided = intent.keptHoldDecisionId !== null;
  const payment = await runtime.payments.lockPayment(tx, intent.paymentId);
  if (payment === undefined) throw new Error('advance: the intent names no payment');
  // also a hold that a new one took the place of (ADR-0023 RH-14)
  if (await isEverSaidCharged(runtime, tx, payment)) throw new CaptureRetryBlocked();
  if (earlier.length === 0) return;
  const authorizations = await runtime.payments.listAuthorizations(tx, payment.id);
  const standing = await readCaptureStanding(runtime, tx, payment, earlier, undefined, decided);
  try {
    requireRetryStillSafe({ standing, authorizations, now: runtime.clock() });
  } catch (error) {
    if (isAppError(error)) throw new CaptureRetryBlocked();
    throw error;
  }
}

/**
 * FIX-COM-005 box 2: a charge or a raise that is sent once more goes out only while nothing says that the hold
 * was charged after all: no report, no answer, no read and no dispute. The provider would know the same id,
 * but what was reported is for a person to settle first. A raise asks at its first send too; the first send of a
 * charge is asked by `earlierAttemptsStillDeclined` (G-COM-005-24).
 */
async function noChargeSinceFirstTry(
  runtime: CommerceRuntime,
  tx: Transaction,
  operationId: string,
): Promise<void> {
  const intent = await runtime.intents.loadIntent(tx, operationId);
  if (intent?.providerOperation === 'replaceAuthorization') {
    // ADR-0023 RH-14: asked at its only send, because the second hold could be charged as well
    const own = await runtime.payments.lockPayment(tx, intent.paymentId);
    if (own === undefined) throw new Error('advance: the intent names no payment');
    if (await isEverSaidCharged(runtime, tx, own)) throw new CaptureRetryBlocked();
    return;
  }
  if (
    intent?.providerOperation !== 'capture' &&
    intent?.providerOperation !== 'adjustAuthorization'
  ) {
    return;
  }
  const raise = intent.providerOperation === 'adjustAuthorization';
  const call = await readPaymentCallStanding(tx, operationId);
  if (!raise && (call === undefined || call.attempts < 2)) return;
  const payment = await runtime.payments.lockPayment(tx, intent.paymentId);
  if (payment === undefined) throw new Error('advance: the intent names no payment');
  const attempts = (await runtime.intents.listIntentsForPayment(tx, payment.id)).filter(
    isCaptureAttempt,
  );
  const items = await runtime.reconciliation.listReconciliationItemsForPayment(tx, payment.id);
  const about = await itemsAbout(runtime, tx, attempts, items);
  if (await isChargeReported(runtime, tx, payment, attempts, about)) {
    throw new CaptureRetryBlocked();
  }
}

/**
 * G-COM-005-25 (ADR-0019 PC-3): a raise, a charge or a refund that the provider did not take, first
 * claimed so long ago that the provider may no longer know its operation id. Sent again it could be a
 * second request, so it is not.
 */
export class RepeatWindowOver extends Error {
  constructor() {
    super('advance: the time in which this request may be sent again is over');
    this.name = 'RepeatWindowOver';
  }
}

/**
 * The claim's check of the time since the first claim, on the database's clock. A first send passes. The
 * release of a hold has no such limit (G-COM-004-1): asked twice it moves no money and frees nothing more,
 * the provider answers a second one that the hold is gone, and closed it could never be asked again.
 */
async function requireRepeatWindow(
  runtime: CommerceRuntime,
  tx: Transaction,
  operationId: string,
): Promise<void> {
  const intent = await runtime.intents.loadIntent(tx, operationId);
  if (intent?.providerOperation === 'releaseAuthorization') return;
  if (!(await isPaymentCallInRepeatWindow(tx, operationId))) throw new RepeatWindowOver();
}

/**
 * The end of a request that may not be sent again (G-COM-005-25): it is closed and stays with a person,
 * under the item it has. What became of it is asked of the provider's own record, and "done" is confirmed
 * (`ReconcilePayment`). Otherwise a raise can be asked for again; the payment of a charge ends once its
 * hold is gone (G-COM-005-14); and a refund goes on counting, so it can never be paid twice, because one
 * that was sent is never withdrawn (C-20, adopted by the lead), until two people confirm that it took
 * nothing (G-COM-002-29).
 */
async function endAfterRepeatWindow(
  runtime: CommerceRuntime,
  tx: Transaction,
  intent: ProviderCallIntent,
  actor: CommerceEventActor,
): Promise<AdvanceOutcome> {
  await runtime.audit(tx, {
    actor: { type: actor.type, id: actor.id },
    action: 'payment.request.not-sent-again',
    resource: { type: 'payment', id: intent.paymentId },
    after: {
      operation_id: intent.operationId,
      refund_id: intent.refundId,
      reason_code: 'REPEAT_WINDOW_OVER',
    },
  });
  return openReconciliation(runtime, tx, intent, 'PROVIDER_NOT_APPLIED', { resolve: true, actor });
}

const WITHHELD = Object.freeze({ kind: 'IN_PROGRESS' as const });

/** A send withheld by the claim's check answers `WITHHELD`; anything else still throws. */
export function answerWithheld(error: unknown): typeof WITHHELD {
  if (error instanceof SendWithheld) return WITHHELD;
  throw error;
}

/** Whether `outcome` is the withheld answer of `answerWithheld`. */
export const isWithheld = (outcome: unknown): boolean => outcome === WITHHELD;

/**
 * G-COM-002-14: in the claim, the last moment before the send, no earlier request of the same kind
 * may be in the way. Nothing is sent then and the request stays open: a repeated key or a person's
 * READ tries again, and the sweep tells a person when nobody does.
 */
async function withholdBehindEarlierRequest(
  runtime: CommerceRuntime,
  tx: Transaction,
  operationId: string,
): Promise<void> {
  const intent = await runtime.intents.loadIntent(tx, operationId);
  // a release has its own check, `requireReleaseStillSafe`
  if (
    intent === undefined ||
    intent.providerOperation === 'capture' ||
    intent.providerOperation === 'releaseAuthorization'
  ) {
    return;
  }
  const payment = await runtime.payments.loadPayment(tx, intent.paymentId);
  if (payment === undefined) throw new Error('advance: the intent names no payment');
  const { providerOperation } = intent;
  if (await earlierRequestInTheWay(runtime, tx, providerOperation, payment, operationId)) {
    throw new SendWithheld();
  }
}

/** The same for an earlier refund that still needs a check at the provider (`refund-checks.ts`). */
async function withholdBehindUncheckedRefund(
  runtime: CommerceRuntime,
  tx: Transaction,
  operationId: string,
): Promise<void> {
  const intent = await runtime.intents.loadIntent(tx, operationId);
  if (intent?.providerOperation !== 'refund') return;
  const payment = await runtime.payments.loadPayment(tx, intent.paymentId);
  if (payment === undefined) throw new Error('advance: the intent names no payment');
  const by = { askedBy: intent.askedByUserId, except: operationId };
  if (await uncheckedRefundInTheWay(runtime, tx, payment, by)) throw new SendWithheld();
}

async function resolutionOf(
  runtime: CommerceRuntime,
  tx: Transaction,
  operationId: string,
): Promise<AdvanceOutcome> {
  const intent = await runtime.intents.loadIntent(tx, operationId);
  if (intent === undefined) throw new Error('advance: the intent vanished');
  // withheld behind an earlier request: still open, nothing sent
  if (intent.resolution === null) return IN_PROGRESS_ELSEWHERE;
  return Object.freeze({ kind: 'RESOLVED', resolution: intent.resolution });
}

export interface AdvanceOptions {
  readonly read?: boolean;
  /** `FollowUp.sendAgain`: without it, a `read` sends nothing. */
  readonly sendAgain?: boolean;
  /** The staff member whose `READ` runs this advance: resolves the item if the call is applied now. */
  readonly resolverUserId?: string;
  /** `AuthorizePayment`'s method reference, in memory only (never stored, FIX-COM-001 D-15). */
  readonly paymentMethodReference?: string;
  /**
   * Review round 2, A: a replayed key's advance. It sends a call that was never claimed, replays a
   * recorded one and waits on one in progress, but never claims again a call the provider did not
   * take (`PROVIDER_UNAVAILABLE`): sending again stays a person's `READ` (plan D-4).
   */
  readonly noResend?: boolean;
  /**
   * FIX-COM-004 D-7: the sweep. No provider is needed or called and nothing is read from it: only
   * the call record is read. A call never claimed opens `PROVIDER_CALL_NOT_SENT` (intent open, for
   * a person's READ); a recorded answer is applied or reconciled as the advance does.
   */
  readonly recordOnly?: boolean;
  /** The actor of what the advance writes; `commerce.provider-answer` by default (D-5). */
  readonly actor?: CommerceEventActor;
}

/**
 * The advance (plan D-4). `read`: a person's `ReconcilePayment READ` (plan D-6) may settle an open
 * call from a bound read. Must run outside any transaction (`callPaymentProvider` refuses inside one).
 */
export async function advancePaymentIntent(
  runtime: CommerceRuntime,
  operationId: string,
  options: AdvanceOptions = {},
): Promise<AdvanceOutcome> {
  // FIX-COM-004 D-6: the audit row and the events of an applied answer carry a correlation; an
  // advance called outside any unit of work (a test, a bare script) runs in a fresh one
  const run = async (): Promise<AdvanceOutcome> => {
    const outcome = await advanceInContext(runtime, operationId, options);
    // last, so a request whose outcome the question settled is not asked about again
    if (options.read === true && options.sendAgain !== true && options.recordOnly !== true) {
      await askIfNotTaken(runtime, operationId, options.actor ?? PROVIDER_ANSWER_ACTOR);
    }
    return outcome;
  };
  if (getContext() !== undefined) return run();
  return runWithContext({ correlation_id: runtime.newId() }, run);
}

/**
 * A person's READ of a request whose outcome nobody knows and that cannot arrive any more (G-COM-002-16):
 * whether the provider's own record shows that nothing was taken, kept with who asked, for another person to
 * confirm (`ReconcilePayment CONFIRM_NOT_TAKEN`). Nothing moves and nothing is settled here.
 */
async function askIfNotTaken(
  runtime: CommerceRuntime,
  operationId: string,
  actor: CommerceEventActor,
): Promise<void> {
  if (actor.type !== 'user') return;
  const database = requireDatabase(runtime);
  const providers = requireProviders(runtime);
  const asked = await database.transaction(async (tx) => {
    const intent = await runtime.intents.loadIntent(tx, operationId);
    if (intent === undefined || (await notTakenStanding(runtime, tx, intent)) !== 'ASK') {
      return undefined;
    }
    const scope = {
      ...(await statusReadScopeOf(runtime, tx, operationId)),
      ...(await notTakenScopeOf(runtime, tx, intent)),
    };
    if (await needsEveryHold(runtime, tx, intent)) return { scope, everyHold: true as const };
    // a hold was reported that names no request, so "never arrived" also needs the homeowner's own list
    const payment = await loadPayment(runtime, tx, intent.paymentId);
    const strayHold =
      (intent.providerOperation === 'authorize' ||
        intent.providerOperation === 'replaceAuthorization') &&
      (await isStrayHoldReported(runtime, tx, payment, intent));
    if (await isNumberUsedForUnknownHold(runtime, tx, intent)) {
      const { accountReference } = scope;
      return {
        scope,
        strayHold,
        wholeAccount: accountReference === undefined ? {} : { accountReference },
      };
    }
    if (intent.providerOperation !== 'refund') return { scope, strayHold };
    const capture = (await runtime.payments.listCaptures(tx, intent.paymentId))[0];
    return { scope, captureReference: capture?.providerReference ?? null };
  });
  if (asked === undefined) return;
  const context = {
    correlationId: getContext()?.correlation_id ?? operationId,
    cancellation: NEVER_CANCELLED,
  };
  if (asked.everyHold === true) {
    const { customerReference } = asked.scope;
    if (customerReference !== undefined) {
      await askForEveryHold(runtime, operationId, actor, customerReference, context);
    }
    return;
  }
  const own = await readNothingTaken(database, providers, operationId, context, asked.scope);
  if (own === undefined) return;
  if (own.failureCode !== null) reportUnsettledRead(runtime, own.failureCode);
  let read = own;
  if (asked.wholeAccount !== undefined && own.goneHold !== null) {
    // the hold under this number was made for the other request: what became of that one is no answer here
    read = { ...own, nothingTaken: false, holdGone: false, goneHold: null };
  } else if (asked.wholeAccount !== undefined && own.nothingTaken) {
    // G-COM-005-29: the other request under this number may have been for another customer, so the account is
    // searched for the number too. That it finds nothing proves nothing by itself; a hold that it finds counts
    const search = await readNothingTaken(
      database,
      providers,
      operationId,
      context,
      asked.wholeAccount,
    );
    if (search === undefined) return;
    if (search.failureCode !== null) reportUnsettledRead(runtime, search.failureCode);
    read = {
      ...own,
      nothingTaken: search.failureCode === null && !search.showsRequest,
      showsRequest: search.showsRequest,
    };
  }
  const holds =
    asked.strayHold === true && read.nothingTaken && asked.scope.customerReference !== undefined
      ? await readHoldsSinceRequest(
          database,
          providers,
          operationId,
          context,
          asked.scope.customerReference,
        )
      : undefined;
  if (holds !== undefined && holds.failureCode !== null) {
    reportUnsettledRead(runtime, holds.failureCode);
  }
  // the refund that the provider keeps may name no request of Fixora, so every refund must be a known one
  const listed =
    asked.captureReference === undefined
      ? undefined
      : await refundsAtProvider(runtime, asked.captureReference, context);
  await database.transaction(async (tx) => {
    const intent = await runtime.intents.lockIntent(tx, operationId);
    if (intent === undefined) throw new Error('advance: the intent vanished');
    await runtime.payments.lockPayment(tx, intent.paymentId);
    const shown =
      listed === undefined
        ? 'AS_RECORDED'
        : refundsShown(
            { startedAt: read.startedAt, listed },
            await runtime.payments.listRefunds(tx, intent.paymentId),
            null,
          );
    // a list that does not agree stops every further refund, whatever becomes of this request,
    // until later ones agree. The question about a closed request keeps the list itself
    if (
      listed !== undefined &&
      (shown === 'DIFFERENT' ||
        (intent.resolution === null &&
          shown === 'AS_RECORDED' &&
          (await refundListToCheck(
            runtime,
            tx,
            await loadPayment(runtime, tx, intent.paymentId),
          )) !== undefined))
    ) {
      const check = { startedAt: read.startedAt, startedOrder: read.startedOrder, listed };
      await onRefundChecked(runtime, tx, operationId, actor, undefined, check);
    }
    const nothingTaken =
      read.nothingTaken &&
      shown === 'AS_RECORDED' &&
      // the amount of the hold says nothing about a raise that is still pending
      (read.holdGone || !(await isRaisePending(tx, intent))) &&
      (asked.strayHold !== true ||
        (holds !== undefined &&
          (await isListWithoutDoubt(runtime, tx, intent, holds, read.goneHold))));
    // settled meanwhile, by a colleague or a report
    if ((await notTakenStanding(runtime, tx, intent)) !== 'ASK') {
      // two people ended it while this read was on its way, and this read shows something of it all the same.
      // A read that only proves nothing says nothing against the one they saw
      if (intent.notTakenAt !== null && (read.showsRequest || shown === 'DIFFERENT')) {
        await openUnlinkedItem(runtime, tx, intent, 'PROVIDER_ANSWER_CONFLICT', { actor });
      }
      return;
    }
    await keepNotTakenRead(runtime, tx, intent, actor, {
      nothingTaken,
      // a new hold that is gone ends no payment: the earlier one counts (`showsOwnHoldGone`)
      holdGone:
        nothingTaken && read.holdGone && intent.providerOperation !== 'replaceAuthorization',
      startedAt: read.startedAt,
      startedOrder: read.startedOrder,
      // a later report about this very hold is old news (G-COM-005-46)
      shownHolds: nothingTaken && read.goneHold !== null ? [read.goneHold] : [],
    });
  });
}

/**
 * The question about every hold of the homeowner since this request (G-COM-005-15), kept for another person to
 * confirm. What it proves is judged under the locks, against everything that was named by then.
 */
async function askForEveryHold(
  runtime: CommerceRuntime,
  operationId: string,
  actor: Extract<CommerceEventActor, { type: 'user' }>,
  customerReference: string,
  context: ProviderCallContext,
): Promise<void> {
  const database = requireDatabase(runtime);
  const providers = requireProviders(runtime);
  const read = await readHoldsSinceRequest(
    database,
    providers,
    operationId,
    context,
    customerReference,
  );
  if (read === undefined) return;
  if (read.failureCode !== null) reportUnsettledRead(runtime, read.failureCode);
  await database.transaction(async (tx) => {
    const intent = await runtime.intents.lockIntent(tx, operationId);
    if (intent === undefined) throw new Error('advance: the intent vanished');
    const payment = await runtime.payments.lockPayment(tx, intent.paymentId);
    if (payment === undefined) throw new Error('advance: the payment vanished');
    const shown = await judgeEveryHold(runtime, tx, payment, intent, read);
    const settled =
      (await notTakenStanding(runtime, tx, intent)) !== 'ASK' ||
      !(await needsEveryHold(runtime, tx, intent));
    if (settled) {
      // two people ended it while this read was on its way, and it shows a hold all the same
      if (intent.notTakenAt !== null && shown.showsRequest) {
        await openUnlinkedItem(runtime, tx, intent, 'PROVIDER_ANSWER_CONFLICT', { actor });
      }
      return;
    }
    await keepNotTakenRead(runtime, tx, intent, actor, {
      nothingTaken: shown.allGone,
      holdGone: shown.allGone,
      startedAt: read.startedAt,
      startedOrder: read.startedOrder,
      shownHolds: shown.ofRequest,
    });
  });
}

/** Keeps what the provider showed, with who asked. */
async function keepNotTakenRead(
  runtime: CommerceRuntime,
  tx: Transaction,
  intent: ProviderCallIntent,
  actor: Extract<CommerceEventActor, { type: 'user' }>,
  shown: Pick<
    NotTakenCheck,
    'nothingTaken' | 'holdGone' | 'startedAt' | 'startedOrder' | 'shownHolds'
  >,
): Promise<void> {
  const { paymentId, operationId } = intent;
  const id = runtime.newId();
  await runtime.intents.recordNotTakenCheck(tx, {
    id,
    paymentId,
    operationId,
    readByUserId: actor.id,
    ...shown,
  });
  await runtime.audit(tx, {
    actor: { type: actor.type, id: actor.id },
    action: 'payment.reconcile.not-taken-read',
    resource: { type: 'payment', id: paymentId },
    after: {
      operation_id: operationId,
      provider_read_id: id,
      nothing_taken: shown.nothingTaken,
      hold_gone: showsOwnHoldGone(intent, shown),
    },
  });
}

/** G-COM-002-5: counted by error code, so a lasting refusal is told apart from an unclear call. */
function reportUnsettledRead(runtime: CommerceRuntime, errorCode: string): void {
  try {
    runtime.logger.warn('commerce: a bound status read did not settle the call', {
      operation: 'ReconcilePayment',
      error_code: errorCode,
    });
    runtime.counter.add(1, {
      operation: 'ReconcilePaymentRead',
      result: 'unsettled',
      error_code: errorCode,
    });
  } catch {
    // telemetry never fails the work it observes
  }
}

/** Every refund the provider keeps of the charge. One it does not answer for whole proves nothing. */
async function refundsAtProvider(
  runtime: CommerceRuntime,
  captureReference: string | null,
  context: ProviderCallContext,
): Promise<RefundListAnswer> {
  if (captureReference === null) return { complete: false };
  try {
    return await readChargeRefunds(requireProviders(runtime), { captureReference }, context);
  } catch (error) {
    if (!isProviderFailure(error)) throw error;
    reportUnsettledRead(runtime, error.code);
    return { complete: false };
  }
}

/**
 * Keeps what a staff member's question says about a further refund (`refund-checks.ts`), beside the read. When
 * the provider's list does not agree with Fixora's records a person is told, also when the read itself found
 * something. `read` is `undefined` when only the list was read.
 */
async function onRefundChecked(
  runtime: CommerceRuntime,
  tx: Transaction,
  operationId: string,
  actor: CommerceEventActor,
  read: KeptClosedCallRead | undefined,
  check: RefundCheckInput,
): Promise<AdvanceOutcome | undefined> {
  const intent = await runtime.intents.lockIntent(tx, operationId);
  if (intent === undefined) throw new Error('advance: the intent vanished');
  const shown = await keepRefundCheck(runtime, tx, intent, actor, read, check);
  if (shown !== 'DIFFERENT') return undefined;
  const kind = 'PROVIDER_ANSWER_CONFLICT';
  const itemId = await openUnlinkedItem(runtime, tx, intent, kind, { actor });
  // the list may show one as failed that was found while another request was asked about
  await keepFoundRefundsShown(runtime, tx, intent.paymentId, actor);
  return Object.freeze({
    kind: 'RECONCILIATION' as const,
    reconciliationKind: kind,
    reconciliationItemId: itemId,
    resolved: true,
  });
}

/**
 * A person's READ about a refund that is recorded as paid, while the provider's list of refunds did not agree
 * with Fixora's records and no two people saw it agree since (`refundListToCheck`): only the list is read
 * again.
 * Nothing is sent and nothing moves. `undefined` when there is nothing of the kind to ask.
 */
async function askForRefundList(
  runtime: CommerceRuntime,
  operationId: string,
  actor: CommerceEventActor,
): Promise<AdvanceOutcome | undefined> {
  const database = requireDatabase(runtime);
  const asked = await database.transaction(async (tx) => {
    const intent = await runtime.intents.loadIntent(tx, operationId);
    if (intent === undefined || !(await isRefundListAsked(runtime, tx, intent))) return undefined;
    const capture = (await runtime.payments.listCaptures(tx, intent.paymentId))[0];
    return {
      captureReference: capture?.providerReference ?? null,
      ...(await runtime.providerEvents.providerAskStart(tx)),
    };
  });
  if (asked === undefined) return undefined;
  const listed = await refundsAtProvider(runtime, asked.captureReference, {
    correlationId: getContext()?.correlation_id ?? operationId,
    cancellation: NEVER_CANCELLED,
  });
  return database.transaction(async (tx) => {
    const { startedAt, startedOrder } = asked;
    const check = { startedAt, startedOrder, listed };
    const told = await onRefundChecked(runtime, tx, operationId, actor, undefined, check);
    return told ?? resolutionOf(runtime, tx, operationId);
  });
}

/**
 * A person's READ of a refund or a charge whose request ended without a result (G-COM-005-13,
 * G-COM-005-12; ADR-0019 PC-5, second and third amendment of 2026-12-24): the provider's record of
 * exactly that refund, or of the hold the charge was asked on, read outside any transaction and kept
 * beside the call record, and audited with who asked and what it said. Nothing moves: money shown as
 * moved waits for `CONFIRM`, with an open item that says so, or one opened here. The read, its audit
 * row and the item are saved together, so money is never known as moved while nothing tells a person.
 * `undefined` when the
 * request may not be asked about, or is open and the record shows nothing to confirm.
 */
async function askTheRecord(
  runtime: CommerceRuntime,
  operationId: string,
  actor: CommerceEventActor,
): Promise<AdvanceOutcome | undefined> {
  const database = requireDatabase(runtime);
  const providers = requireProviders(runtime);
  const asked = await database.transaction(async (tx) => {
    const intent = await runtime.intents.loadIntent(tx, operationId);
    if (intent === undefined || (await readStandingOf(runtime, tx, intent)) !== 'ASK') {
      return undefined;
    }
    const scope = await statusReadScopeOf(runtime, tx, operationId);
    if (makesHold(intent)) {
      const holdReference = await holdToReadOf(runtime, tx, intent);
      if (holdReference === undefined) throw new Error('advance: the hold has no reference');
      // G-COM-005-44: one that was answered with "pending" is asked for what became of it
      const pending = (await pendingHoldReference(runtime, tx, intent)) === holdReference;
      return { scope: { holdReference, ...(pending ? { pendingHold: true as const } : {}) } };
    }
    if (
      intent.providerOperation !== 'capture' &&
      intent.providerOperation !== 'releaseAuthorization' &&
      intent.providerOperation !== 'adjustAuthorization'
    ) {
      if (intent.providerOperation !== 'refund') return { scope };
      const capture = (await runtime.payments.listCaptures(tx, intent.paymentId))[0];
      const refunds = await runtime.payments.listRefunds(tx, intent.paymentId);
      const recorded =
        refunds.find((r) => r.id === intent.refundId && r.status === 'COMPLETED')
          ?.providerReference ?? null;
      return {
        // of one that is recorded as paid, exactly that refund is asked about (G-COM-005-37)
        scope: recorded === null ? scope : { ...scope, refundReference: recorded },
        refundsOf: {
          captureReference: capture?.providerReference ?? null,
          ...(await runtime.providerEvents.providerAskStart(tx)),
        },
      };
    }
    const hold = (await runtime.payments.listAuthorizations(tx, intent.paymentId)).find(
      (a) => a.id === intent.paymentAuthorizationId,
    );
    if (hold?.providerReference === null || hold === undefined) {
      throw new Error('advance: the hold the intent names has no provider reference');
    }
    return { scope: { holdReference: hold.providerReference } };
  });
  if (asked === undefined) return undefined;
  const context = {
    correlationId: getContext()?.correlation_id ?? operationId,
    cancellation: NEVER_CANCELLED,
  };
  const check =
    asked.refundsOf === undefined
      ? undefined
      : {
          startedAt: asked.refundsOf.startedAt,
          startedOrder: asked.refundsOf.startedOrder,
          listed: await refundsAtProvider(runtime, asked.refundsOf.captureReference, context),
        };
  let outcome: AdvanceOutcome | undefined;
  const read = await readClosedCall(
    database,
    providers,
    operationId,
    context,
    asked.scope,
    async (tx, kept) => {
      outcome = await onReadKept(runtime, tx, operationId, actor, kept);
      // a request that is still open has a refund at the provider that no record names yet: only a read that
      // says what became of it can be compared with the list
      const isOver =
        kept.finding !== 'NOTHING' ||
        kept.showed === 'PAID_OTHERWISE' ||
        (await runtime.intents.loadIntent(tx, operationId))?.resolution !== null;
      if (check !== undefined && isOver) {
        outcome = (await onRefundChecked(runtime, tx, operationId, actor, kept, check)) ?? outcome;
      }
    },
  );
  if (read.kind === 'READ' && read.failureCode !== null) {
    reportUnsettledRead(runtime, read.failureCode);
  }
  return outcome;
}

/** What a kept read of a refund or charge means here, in the transaction that keeps it. */
async function onReadKept(
  runtime: CommerceRuntime,
  tx: Transaction,
  operationId: string,
  actor: CommerceEventActor,
  read: KeptClosedCallRead,
): Promise<AdvanceOutcome | undefined> {
  // the call's record is held by the row just written, then the request, then the payment: the order
  // of a claim and of a report
  const intent = await runtime.intents.lockIntent(tx, operationId);
  if (intent === undefined) throw new Error('advance: the intent vanished');
  await runtime.audit(tx, {
    // the person who asked (the composition passes them as the actor of a READ)
    actor: { type: actor.type, id: actor.id },
    action: 'payment.reconcile.read-result',
    resource: { type: 'payment', id: intent.paymentId },
    after: {
      operation_id: operationId,
      refund_id: intent.refundId,
      provider_read: read.finding,
      // what it showed when that proves nothing: paid otherwise, still pending, or not readable
      provider_showed: read.showed,
      ...(read.holdShown === null ? {} : { hold_shown: read.holdShown }),
      provider_read_id: read.readId,
    },
  });
  const ofHold = read.showed === 'HELD' || read.showed === 'CHARGED' ? read.showed : null;
  if (
    intent.resolution === null &&
    isReplacedHoldRelease(intent) &&
    (read.finding === 'SUCCEEDED' || ofHold === 'CHARGED')
  ) {
    // G-COM-005-44: the replaced hold was charged, so it is never freed. Closed with a person, the hold itself can
    // be asked about, and two people settle a charge of it (ADR-0023 RH-14)
    await runtime.payments.lockPayment(tx, intent.paymentId);
    return openReconciliation(runtime, tx, intent, 'PROVIDER_ANSWER_CONFLICT', {
      resolve: true,
      actor,
    });
  }
  if (intent.providerOperation !== 'refund' && (read.finding !== 'NOTHING' || ofHold !== null)) {
    const told = await keepFalseChargeRead(runtime, tx, intent, actor, read.readId);
    if (told !== undefined) return told;
  }
  if (read.finding === 'NOTHING' && makesHold(intent)) {
    const told = await tellOfUnclearHold(runtime, tx, intent, actor, read.readId);
    if (told !== undefined) return told;
  }
  // a refund shown as paid for another amount or under another name, as still pending, or in an answer
  // nobody can read: nothing can be confirmed from it, and a person is told
  const isRefund = intent.providerOperation === 'refund';
  const isOpen = intent.resolution === null;
  // an open one goes on waiting while it is pending, or shown in an answer nobody can read
  const showed = isRefund && (!isOpen || read.showed === 'PAID_OTHERWISE') ? read.showed : null;
  // G-COM-002-16: it failed, and the request still waits for that. A person confirms it, as PC-5a has it
  const failed = isRefund && isOpen && read.finding === 'DECLINED';
  if (
    read.finding === 'DECLINED' &&
    (await failCountedRefundAgain(runtime, tx, intent, read.readId))
  ) {
    await auditRefundChanged(runtime, tx, intent, actor, read.readId, 'FAILED');
    await openOwedItems(runtime, tx, intent.paymentId, actor);
  }
  const recorded = await tellOfRecordedRefund(runtime, tx, intent, actor, read);
  if (recorded !== undefined) return recorded;
  const ofPending = await tellOfPendingRequest(runtime, tx, intent, actor, read);
  if (ofPending !== undefined) return ofPending;
  if (read.finding !== 'SUCCEEDED' && showed === null && !failed) {
    return intent.resolution === null ? undefined : resolutionOf(runtime, tx, operationId);
  }
  if (await tellOfChargeAfterTheEnd(runtime, tx, intent, read.finding)) {
    return Object.freeze({
      kind: 'RECONCILIATION' as const,
      reconciliationKind: 'PROVIDER_ANSWER_CONFLICT' as const,
      reconciliationItemId: await openUnlinkedItem(
        runtime,
        tx,
        intent,
        'PROVIDER_ANSWER_CONFLICT',
        {
          actor,
        },
      ),
      resolved: true,
    });
  }
  // recorded meanwhile, by a colleague or a report: nothing is left to confirm
  if ((await readStandingOf(runtime, tx, intent)) !== 'ASK') {
    return Object.freeze({ kind: 'ALREADY_APPLIED' as const });
  }
  await runtime.payments.lockPayment(tx, intent.paymentId);
  // a refund that another one replaced counts again when the record says that money went back, as after
  // a report that it was paid. An answer that says neither leaves it as the provider first answered: it
  // would count for good, and the homeowner could not get what is still owed. The open item holds every
  // other refund meanwhile
  if (read.finding === 'SUCCEEDED' || showed === 'PAID_OTHERWISE') {
    if (await countFailedRefundAgain(runtime, tx, intent)) {
      await auditRefundChanged(runtime, tx, intent, actor, read.readId, 'REQUESTED');
      await openOwedItems(runtime, tx, intent.paymentId, actor);
    }
  }
  // an item that only says "declined" or "unknown" tells nobody that the provider shows it done. One
  // still pending needs an item of its own: it stays open until the provider's record is clear
  const pending = showed === 'PENDING';
  const open = (await itemsAboutRequest(runtime, tx, intent)).find(
    (i) =>
      i.status === 'OPEN' &&
      (pending
        ? isPendingItem(intent, i)
        : AWAITS_PERSON.has(i.kind) &&
          // the pending one does not say that money went back, and a person may now close it
          !(showed === 'PAID_OTHERWISE' && isPendingItem(intent, i))),
  );
  const kind =
    read.finding === 'SUCCEEDED' || failed || pending
      ? 'CONFIRMATION_REQUIRED'
      : 'PROVIDER_ANSWER_CONFLICT';
  return Object.freeze({
    kind: 'RECONCILIATION' as const,
    reconciliationKind: kind,
    reconciliationItemId:
      open?.id ?? (await openUnlinkedItem(runtime, tx, intent, kind, { actor })),
    resolved: true,
  });
}

/**
 * G-COM-005-44: the read of a hold, a charge or a release that was answered with "pending". What settles it, a
 * person confirms next; a hold that stands with another amount than asked is no answer to the request, and a
 * person looks. `undefined`: it goes on waiting, or it is told of like every other request.
 */
async function tellOfPendingRequest(
  runtime: CommerceRuntime,
  tx: Transaction,
  intent: ProviderCallIntent,
  actor: CommerceEventActor,
  read: KeptClosedCallRead,
): Promise<AdvanceOutcome | undefined> {
  const { operationId, providerOperation } = intent;
  if (providerOperation === 'refund' || providerOperation === 'adjustAuthorization')
    return undefined;
  if (intent.resolution !== null || read.finding === 'SUCCEEDED') return undefined;
  if ((await readPaymentCall(tx, operationId))?.status !== 'PENDING') return undefined;
  const settles = read.finding === 'DECLINED' || read.holdShown === 'MADE';
  if (!settles && !(makesHold(intent) && read.showed === 'HELD')) return undefined;
  if ((await readStandingOf(runtime, tx, intent)) !== 'ASK') return undefined;
  await runtime.payments.lockPayment(tx, intent.paymentId);
  const kind = settles ? 'CONFIRMATION_REQUIRED' : 'PROVIDER_ANSWER_CONFLICT';
  const open = (await itemsAboutRequest(runtime, tx, intent)).find(
    (item) => item.status === 'OPEN' && AWAITS_PERSON.has(item.kind),
  );
  return Object.freeze({
    kind: 'RECONCILIATION' as const,
    reconciliationKind: kind,
    reconciliationItemId:
      open?.id ?? (await openUnlinkedItem(runtime, tx, intent, kind, { actor })),
    resolved: false,
  });
}

/**
 * G-COM-005-37: the read of a refund that is recorded as paid. When the provider shows it as failed, another
 * person confirms that next, so an item stays open that says so. Whatever else it shows moves nothing.
 * `undefined` for every other request.
 */
async function tellOfRecordedRefund(
  runtime: CommerceRuntime,
  tx: Transaction,
  intent: ProviderCallIntent,
  actor: CommerceEventActor,
  read: KeptClosedCallRead,
): Promise<AdvanceOutcome | undefined> {
  if (intent.providerOperation !== 'refund') return undefined;
  await runtime.payments.lockPayment(tx, intent.paymentId);
  const refunds = await runtime.payments.listRefunds(tx, intent.paymentId);
  const refund = refunds.find((r) => r.id === intent.refundId);
  if (refund?.status !== 'COMPLETED') return undefined;
  const latest = await latestClosedCallRead(tx, intent.operationId);
  if (latest?.id !== read.readId || !showsRecordedFailed(latest, refund)) {
    return Object.freeze({ kind: 'ALREADY_APPLIED' as const });
  }
  const kind = 'PROVIDER_ANSWER_CONFLICT';
  return Object.freeze({
    kind: 'RECONCILIATION' as const,
    reconciliationKind: kind,
    reconciliationItemId:
      (await runtime.reconciliation.findOpenItemOfOperation(tx, intent.operationId, kind)) ??
      (await openUnlinkedItem(runtime, tx, intent, kind, { actor })),
    resolved: true,
  });
}

/**
 * FIX-COM-005 box 4: a person's read shows the hold gone of an ended payment that was said to be charged. It
 * is kept with who asked, because another person must confirm it, and an item says that it waits. The same for
 * the kept hold of an ended job, there also when the read shows that hold still on the card, or charged; and for
 * a payment that waits, when what the read shows needs a second person (`readNeedsTwo`).
 */
async function keepFalseChargeRead(
  runtime: CommerceRuntime,
  tx: Transaction,
  intent: ProviderCallIntent,
  actor: CommerceEventActor,
  readId: string,
): Promise<AdvanceOutcome | undefined> {
  const payment = await runtime.payments.lockPayment(tx, intent.paymentId);
  const read = await latestClosedCallRead(tx, intent.operationId);
  if (actor.type !== 'user' || read?.id !== readId) return undefined;
  if (!(await readNeedsTwo(runtime, tx, payment, intent, read))) {
    const hold =
      (await holdToCheckOf(runtime, tx, payment, intent)) ??
      // a second charge by one of several holds of one request (RH-16)
      (read.ofHold === 'CHARGED'
        ? (await severalHoldsOf(runtime, tx, payment, intent)).find(
            (one) => one.reference === (read.holdCharge ?? read.fact)?.providerReference,
          )
        : undefined);
    if (hold === undefined || payment === undefined) return undefined;
    const charged = read.ofHold === 'CHARGED';
    // that it is still on the card ends nothing for a payment that ended, or a hold that was never recorded
    const stands = payment.state !== 'AUTH_FAILED' && hold.rows.length > 0;
    if (read.finding !== 'DECLINED' && !charged && !stands) return undefined;
    // one payment records one charge: a second one is not taken into the record here, and a person keeps an
    // item about it for as long as it stands (`isLastSignOfChargedHold`)
    if (charged && PAYMENT_STATES_CHARGED.includes(payment.state)) {
      const about = await openItemsAboutHold(runtime, tx, payment, hold);
      const conflict = 'PROVIDER_ANSWER_CONFLICT';
      return Object.freeze({
        kind: 'RECONCILIATION' as const,
        reconciliationKind: conflict,
        reconciliationItemId:
          about[0]?.id ?? (await openUnlinkedItem(runtime, tx, intent, conflict, { actor })),
        resolved: true,
      });
    }
  }
  await runtime.keptHolds.recordFalseChargeRead(tx, {
    providerReadId: readId,
    paymentId: intent.paymentId,
    operationId: intent.operationId,
    readAt: read.readAt,
    readOrder: read.readOrder,
    readByUserId: actor.id,
    result: read.ofHold === 'CHARGED' || read.finding === 'SUCCEEDED' ? 'CHARGED' : 'FALSE',
  });
  if (
    intent.resolution === null &&
    isCaptureAttempt(intent) &&
    read.finding === 'DECLINED' &&
    payment !== undefined &&
    (await holdsOf(runtime, tx, payment)).length > 1
  ) {
    // the answer to the charge was lost and its hold is gone, so nothing is awaited any more. Left open, it would
    // stop the question about another hold of the payment that this confirmation may need first (RH-14)
    return openReconciliation(runtime, tx, intent, 'CONFIRMATION_REQUIRED', {
      resolve: true,
      actor,
    });
  }
  // of a charge made as asked, an item that only says "declined" or "unknown" tells nobody that it was made, and
  // neither does one about another hold of the payment (ADR-0023 RH-14)
  const made = isCaptureAttempt(intent) && read.finding === 'SUCCEEDED';
  const holds = payment === undefined || !made ? [] : await holdsOf(runtime, tx, payment);
  const own = holds.length > 1 ? holdOfRequest(holds, intent) : undefined;
  const items =
    payment === undefined || own === undefined
      ? await listMoneyItems(runtime, tx, intent.paymentId)
      : await openItemsAboutHold(runtime, tx, payment, own);
  const open = items.find(
    (item) =>
      item.status === 'OPEN' &&
      item.kind !== KEPT_HOLD_ITEM &&
      // it asks who gets the money of a charge, never about a hold (G-COM-002-27)
      item.kind !== CHARGED_JOB_ITEM &&
      // and these ask which rule the company's pay waits for
      !isUndecidedPayItem(item) &&
      (!made || AWAITS_PERSON.has(item.kind)),
  );
  const kind = 'CONFIRMATION_REQUIRED';
  return Object.freeze({
    kind: 'RECONCILIATION' as const,
    reconciliationKind: kind,
    reconciliationItemId:
      open?.id ?? (await openUnlinkedItem(runtime, tx, intent, kind, { actor })),
    resolved: true,
  });
}

/**
 * G-COM-005-14: a colleague's read, asked before a person confirmed that the hold is gone, comes back
 * after that and shows the hold as charged. The payment ended, so nothing else would tell of it.
 */
async function tellOfChargeAfterTheEnd(
  runtime: CommerceRuntime,
  tx: Transaction,
  intent: ProviderCallIntent,
  finding: KeptClosedCallRead['finding'],
): Promise<boolean> {
  if (!isCaptureAttempt(intent) || finding !== 'SUCCEEDED') return false;
  return (await runtime.payments.lockPayment(tx, intent.paymentId))?.state === 'AUTH_FAILED';
}

/** G-COM-002-23: a read made a refund count again, or fail again; the record says which read. */
async function auditRefundChanged(
  runtime: CommerceRuntime,
  tx: Transaction,
  intent: ProviderCallIntent,
  actor: CommerceEventActor,
  readId: string,
  status: 'REQUESTED' | 'FAILED',
): Promise<void> {
  await runtime.audit(tx, {
    actor: { type: actor.type, id: actor.id },
    action: 'payment.refund.changed-by-read',
    resource: { type: 'payment', id: intent.paymentId },
    after: {
      operation_id: intent.operationId,
      refund_id: intent.refundId,
      refund_status: status,
      provider_read_id: readId,
    },
  });
}

/**
 * G-COM-005-15: a colleague's read, asked before a person confirmed that the wrong hold is gone, comes
 * back after that and shows nothing. It is newer than the confirmed one, so it is no proof that the hold
 * is gone, and it stands in the way of a new card. The payment ended and its items are closed, so
 * without an item of its own the homeowner would wait and nobody would know. Closing it after a look at
 * the provider lets a new card through. `undefined`: the payment still waits, with an open item, or a
 * newer read is there.
 */
async function tellOfUnclearHold(
  runtime: CommerceRuntime,
  tx: Transaction,
  intent: ProviderCallIntent,
  actor: CommerceEventActor,
  readId: string,
): Promise<AdvanceOutcome | undefined> {
  const payment = await runtime.payments.lockPayment(tx, intent.paymentId);
  const settledBefore =
    payment?.state === 'AUTH_FAILED' ||
    // a new hold that was not recorded: the payment stands on the earlier one (ADR-0023 RH-14)
    (payment?.state === 'AUTHORIZED' && intent.resolution === 'RECONCILIATION');
  if (!settledBefore) return undefined;
  if ((await latestClosedCallRead(tx, intent.operationId))?.id !== readId) return undefined;
  const open = (await itemsAboutRequest(runtime, tx, intent)).find((i) => i.status === 'OPEN');
  return Object.freeze({
    kind: 'RECONCILIATION' as const,
    reconciliationKind: 'PROVIDER_OUTCOME_UNKNOWN' as const,
    reconciliationItemId:
      open?.id ??
      (await openUnlinkedItem(runtime, tx, intent, 'PROVIDER_OUTCOME_UNKNOWN', { actor })),
    resolved: true,
  });
}

/**
 * A question about a request that the provider did not take and that may not be sent any more ends it, as a
 * try to send it would. `undefined` while it may still be sent.
 */
async function endIfRepeatWindowOver(
  runtime: CommerceRuntime,
  tx: Transaction,
  operationId: string,
  actor: CommerceEventActor,
): Promise<AdvanceOutcome | undefined> {
  const intent = await runtime.intents.lockIntent(tx, operationId);
  if (intent === undefined) throw new Error('advance: the intent vanished');
  if (
    intent.resolution !== null ||
    // a release frees money, so it has no last moment
    intent.providerOperation === 'releaseAuthorization' ||
    (await isPaymentCallInRepeatWindow(tx, operationId))
  ) {
    return undefined;
  }
  if (await callRecordedSince(tx, operationId)) return IN_PROGRESS_ELSEWHERE;
  return endAfterRepeatWindow(runtime, tx, intent, actor);
}

async function advanceInContext(
  runtime: CommerceRuntime,
  operationId: string,
  options: AdvanceOptions,
): Promise<AdvanceOutcome> {
  const database = requireDatabase(runtime);
  const recordOnly = options.recordOnly === true;
  // the sweep needs no provider: it never calls one (D-7)
  const providers = recordOnly ? undefined : requireProviders(runtime);
  const prepared = await database.transaction((tx) =>
    prepare(runtime, tx, operationId, options.paymentMethodReference),
  );
  if (prepared.kind === 'RESOLVED') {
    if (options.read !== true || recordOnly) return Object.freeze(prepared);
    const actor = options.actor ?? PROVIDER_ANSWER_ACTOR;
    return (
      (await withdrawRefusedRelease(runtime, operationId, { actor })) ??
      (await askTheRecord(runtime, operationId, actor)) ??
      (await askForRefundList(runtime, operationId, actor)) ??
      Object.freeze(prepared)
    );
  }
  if (providers !== undefined && prepared.provider !== providers.provider) {
    throw new TypeError('advancePaymentIntent: the composed provider is not the payment provider');
  }
  const run: AdvanceRun = {
    actor: options.actor ?? PROVIDER_ANSWER_ACTOR,
    ...(options.resolverUserId === undefined ? {} : { resolverUserId: options.resolverUserId }),
    // what a person may do next: send again a call whose request can be rebuilt
    canResend: prepared.kind === 'CALL',
    ...(recordOnly ? { recordOnly: true } : {}),
  };
  const context = {
    correlationId: getContext()?.correlation_id ?? operationId,
    cancellation: NEVER_CANCELLED,
  };
  // FIX-COM-005 box 2 (G-COM-002-16, G-COM-002-29): a question never sends anything. A request that was not
  // taken goes out again only when a person asks for exactly that
  const onlyReads = options.read === true && options.sendAgain !== true;
  const sentAgainBy = options.sendAgain === true ? options.resolverUserId : undefined;
  let outcome: CallOutcome;
  const held =
    prepared.kind === 'CALL' && options.noResend === true
      ? await recordedOutcome(runtime, operationId)
      : undefined;
  const replayed =
    held?.kind === 'RESULT' && held.result.status === 'NOT_APPLIED' ? held : undefined;
  if (replayed === undefined && prepared.kind === 'CALL' && providers !== undefined) {
    // G-COM-002-23: a refund gives money back, so it is sent whatever became of the work order
    const { operation } = prepared.request;
    const withheld =
      operation === 'refund' || prepared.freesReplaced
        ? undefined
        : operation === 'releaseAuthorization'
          ? await withholdIfJobNotEnded(
              runtime,
              operationId,
              prepared.workOrderId,
              run,
              prepared.decided,
            )
          : await withholdIfNotChargeable(
              runtime,
              operationId,
              prepared.workOrderId,
              run,
              prepared.decided,
            );
    // a question ends such a request as well: it must never go out
    if (withheld !== undefined) return withheld;
  }
  if (replayed !== undefined) {
    // the replay path never re-sends: the record answers, and the intent stays open for a person's
    // READ, which may send again (canResend keeps describing what a person may do)
    outcome = replayed;
  } else if (prepared.kind === 'CALL' && providers !== undefined && !onlyReads) {
    const stillOpen = intentStillOpen((tx) => runtime.intents.lockIntent(tx, operationId));
    const sent = await callPaymentProvider(database, providers, prepared.request, context, {
      beforeSend: async (tx) => {
        await stillOpen(tx);
        // before every other check: whatever they say, this request is not sent any more
        await requireRepeatWindow(runtime, tx, operationId);
        await noChargeSinceFirstTry(runtime, tx, operationId);
        await earlierAttemptsStillDeclined(runtime, tx, operationId);
        const stop = await disputeStopsRefund(runtime, tx, operationId, sentAgainBy);
        if (stop !== undefined) throw new RefundRetryBlocked(stop);
        if (!(await replacedRefundsStillFailed(runtime, tx, operationId))) {
          throw new RefundRetryBlocked('REPLACED_REFUND_IN_DOUBT');
        }
        if (!(await noOutsideRecordOfRefund(runtime, tx, operationId))) {
          throw new RefundRetryBlocked('OUTSIDE_RECORD_WAITING');
        }
        if (!(await refundsFitTheCharge(runtime, tx, operationId))) {
          throw new RefundRetryBlocked('EXCEEDS_CHARGE');
        }
        await withholdBehindEarlierRequest(runtime, tx, operationId);
        const about = await refundNewsSinceAsked(runtime, tx, operationId);
        if (about !== undefined) throw new RefundRetryBlocked('NEWS_SINCE_ASKED', about);
        await withholdBehindUncheckedRefund(runtime, tx, operationId);
        await requireReleaseStillSafe(runtime, tx, operationId);
      },
    }).catch((error: unknown) =>
      error instanceof CaptureRetryBlocked ||
      error instanceof RefundRetryBlocked ||
      error instanceof RepeatWindowOver ||
      error instanceof ReleaseBlocked
        ? error
        : answerWithheld(error),
    );
    if (sent instanceof ReleaseBlocked) {
      return sent.mayBeCharged
        ? withdrawRelease(runtime, operationId, run)
        : releaseNotSent(runtime, operationId, run);
    }
    if (sent instanceof Error) {
      // nothing was sent: the attempt is closed and handed to a person. An attempt the provider did
      // not take keeps its own item (PROVIDER_NOT_APPLIED), which says so too
      const closed = await database.transaction(async (tx) => {
        const intent = await runtime.intents.lockIntent(tx, operationId);
        if (intent === undefined) throw new Error('advance: the intent vanished');
        if (intent.resolution !== null) {
          return Object.freeze({ kind: 'RESOLVED' as const, resolution: intent.resolution });
        }
        if (await callRecordedSince(tx, operationId)) return IN_PROGRESS_ELSEWHERE;
        if (sent instanceof RepeatWindowOver) {
          return endAfterRepeatWindow(runtime, tx, intent, run.actor);
        }
        const waits =
          sent instanceof RefundRetryBlocked &&
          (sent.by === 'DISPUTE' || sent.by === 'SAME_PERSON') &&
          (await triedRefundWaits(runtime, tx, intent));
        if (sent instanceof RefundRetryBlocked && !waits) {
          await runtime.audit(tx, {
            actor: { type: run.actor.type, id: run.actor.id },
            action: 'payment.refund.not-sent',
            resource: { type: 'payment', id: intent.paymentId },
            after: {
              operation_id: operationId,
              refund_id: intent.refundId,
              reason_code: sent.by,
              about_operation_id: sent.aboutOperationId,
            },
          });
        }
        return openReconciliation(runtime, tx, intent, 'PROVIDER_CALL_NOT_SENT', {
          resolve: !waits,
          actor: run.actor,
        });
      });
      if (!(sent instanceof RepeatWindowOver) || options.read !== true) return closed;
      // the person who asked wants to know what became of it: the same READ asks the provider's record
      return (await askTheRecord(runtime, operationId, run.actor)) ?? closed;
    }
    outcome = sent;
    if (isWithheld(outcome)) {
      // FIX-COM-002 P3-7: closed by another advance before this claim, or an earlier request is in
      // the way; nothing was sent
      return database.transaction(async (tx) => resolutionOf(runtime, tx, operationId));
    }
  } else {
    const recorded = await recordedOutcome(runtime, operationId);
    if (
      onlyReads &&
      recorded?.kind === 'RESULT' &&
      recorded.result.status === 'NOT_APPLIED' &&
      recorded.result.retryable
    ) {
      const ended = await database.transaction((tx) =>
        endIfRepeatWindowOver(runtime, tx, operationId, run.actor),
      );
      if (ended !== undefined) {
        return (await askTheRecord(runtime, operationId, run.actor)) ?? ended;
      }
    }
    if (recorded === undefined) {
      // never claimed, so never sent (PC-3); without the method reference it cannot be sent now,
      // and the sweep sends nothing at all (D-7)
      return database.transaction(async (tx) => {
        const intent = await runtime.intents.lockIntent(tx, operationId);
        if (intent === undefined) throw new Error('advance: the intent vanished');
        if (intent.resolution !== null) {
          return Object.freeze({ kind: 'RESOLVED' as const, resolution: intent.resolution });
        }
        if (recordOnly) {
          // G-COM-002-2: ten minutes on, the first attempt is gone. Closing the intent here also stops
          // it, should it still come: its claim finds the intent closed and sends nothing
          const ended = await endIfUntaken(runtime, tx, intent, 'NEVER_SENT', run.actor);
          if (ended !== undefined) return ended;
        }
        // review round 2, B1: the intent stays open, so a late answer of a call still on its way
        // (a READ ahead of the first attempt's claim) is applied, or confirmed, not lost
        return openReconciliation(runtime, tx, intent, 'PROVIDER_CALL_NOT_SENT', {
          // the same for a new hold: the payer can ask once more, also with another card
          resolve: recordOnly && intent.providerOperation === 'replaceAuthorization',
          actor: run.actor,
        });
      });
    }
    outcome = recorded;
  }
  if (outcome.kind === 'RECONCILE' && options.read === true && providers !== undefined) {
    let resolved: Awaited<ReturnType<typeof resolvePaymentCall>>;
    try {
      const scope = await database.transaction((tx) => statusReadScopeOf(runtime, tx, operationId));
      resolved = await resolvePaymentCall(database, providers, operationId, context, scope);
    } catch (error) {
      // a bound status read the provider could not answer (unavailable, unclear, an answer that
      // cannot be read) settles nothing: the call stays unclear and reaches a person through the
      // intent's item, like a read that found nothing (ADR-0019 PC-5); a defect still throws. Before
      // this, a READ whose read failed threw out of its after-commit step instead of answering the
      // item (CI run 46230548152, the READ racing the command's own advance)
      if (!isProviderFailure(error)) throw error;
      // G-COM-002-5 (FIX-COM-006 Part 2, plan P2-D13)
      reportUnsettledRead(runtime, error.code);
      resolved = Object.freeze({ kind: 'UNRESOLVED' as const });
    }
    if (resolved.kind === 'UNRESOLVED') {
      // G-COM-005-12: a charge leaves nothing at the provider to find by its id, so its hold is read
      const about = await askTheRecord(runtime, operationId, run.actor);
      if (about !== undefined) return about;
    }
    if (resolved.kind === 'RESOLVED' || resolved.kind === 'NOT_OPEN') {
      const saved = await database.transaction((tx) => readUncomparedAnswer(tx, operationId));
      outcome = Object.freeze({
        kind: 'RESULT',
        result: resolved.result,
        replayed: true,
        conflict: saved?.conflict === true,
      });
    }
  }
  if (
    options.read === true &&
    providers !== undefined &&
    outcome.kind === 'RESULT' &&
    !outcome.conflict &&
    (outcome.result.status === 'PENDING' ||
      // G-COM-005-51: found later, while another hold is named: each of them is asked about
      (await database.transaction(async (tx) => {
        const intent = await runtime.intents.loadIntent(tx, operationId);
        return intent !== undefined && (await isFoundBesideAnother(runtime, tx, intent));
      })))
  ) {
    // G-COM-002-16: "pending", and nothing was reported since: what the provider's record shows now
    const about = await askTheRecord(runtime, operationId, run.actor);
    if (about !== undefined) return about;
  }
  const settled = outcome;
  try {
    return await database.transaction((tx) => applyOutcome(runtime, tx, operationId, settled, run));
  } catch (error) {
    if (!isWriteConflict(error)) throw error;
  }
  // the FIX-COM-003 hand-off: re-read and re-run the rule once, then hand the fact to a person
  try {
    return await database.transaction((tx) => applyOutcome(runtime, tx, operationId, settled, run));
  } catch (error) {
    if (!isWriteConflict(error)) throw error;
  }
  return database.transaction(async (tx) => {
    const intent = await runtime.intents.lockIntent(tx, operationId);
    if (intent === undefined) throw new Error('advance: the intent vanished');
    if (intent.resolution !== null) {
      return Object.freeze({ kind: 'RESOLVED' as const, resolution: intent.resolution });
    }
    return openReconciliation(runtime, tx, intent, 'APPLY_CONFLICT', {
      resolve: false,
      actor: run.actor,
    });
  });
}
