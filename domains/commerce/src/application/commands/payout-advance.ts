import { type Money, money, subtract } from '@fixora/money';
import { NEVER_CANCELLED, isProviderFailure } from '@fixora/platform-adapters';
import { AFTER_OUTSIDE, type Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import { getContext, runWithContext } from '@fixora/platform-observability';
import {
  type CallOutcome,
  type KeptPayoutRead,
  type PaymentCallRequest,
  type PaymentCallResult,
  type PaymentProviderFact,
  type RegisteredPaymentProviders,
  type SilentPayoutReadOutcome,
  callPaymentProvider,
  markAnswerCompared,
  readPaymentCall,
  readPaymentCallStanding,
  readPayoutByList,
  readSilentPayout,
  readStuckPayout,
  readUncomparedAnswer,
  resolvePaymentCall,
} from '@fixora/platform-payments';

import type { Payout, PayoutReleaseIntent } from '../../domain/aggregates/model.js';
import { COMMERCE_WRITE_CONFLICT } from '../../domain/errors/commerce-errors.js';
import {
  type EligibilityReason,
  confirmPayoutRelease,
  evaluatePayoutEligibility,
  failPayoutRelease,
} from '../../domain/state-machines/payout-operations.js';
import type { CommerceEventActor, CommerceFact } from '../ports/ports.js';
import { PROVIDER_ANSWER_ACTOR } from './actors.js';
import {
  type AdvanceOutcome,
  IN_PROGRESS_ELSEWHERE,
  SendWithheld,
  type ReconciliationKind,
  answerWithheld,
  asksReconciliation,
  callRecordedSince,
  intentStillOpen,
  recordedOutcome,
  isWithheld,
  isWriteConflict,
} from './advance.js';
import {
  type PayoutRuntime,
  earlierAnswerInConflict,
  eligibilityFactsOf,
  releaseRuleOf,
  wasSetUpBySender,
} from './payout-commands.js';
import { type PayeeAt, askPayeeStatusInTime, tellOfPayee } from './payee-status.js';
import {
  isLaterAttemptTurnedDown,
  isRepeatSent,
  isRepeatsOwnAttempt,
  repeatRefusal,
} from './payout-repeat.js';
import { earlierRequestsRefuse, lockReleaseRequests } from './payout-start-again.js';
import { type PayoutReadWay, readWayOf } from './payout-outcome.js';
import { openSilenceItem } from './payout-silence.js';
import {
  closeRepeatedItem,
  isStuck,
  openItemOfRelease,
  payoutFailureInDoubt,
  readsWholeList,
  resolveApplied,
} from './payout-stuck.js';
import { closedItemHoldingPayout, refundsThatMayTakeMoney } from './refund-unpaid.js';
import { handOver, requireDatabase, requireProviders } from './runtime.js';

/**
 * The advance of a payout release intent (FIX-COM-002 plan P3-D7; ADR-0019 PC-3, PC-4, PC-8; T1):
 * what runs once a person's `ReleasePayout` committed, outside any transaction. Idempotent and
 * re-runnable (the route's after-commit step, a replayed key):
 *
 * 1. the intent is read in a transaction of its own; a resolved one answers its resolution;
 * 2. immediately before a call is SENT (none recorded yet, or a re-send of one the provider did not
 *    take), the release rule and the eligibility facts are read again (PR #579 HIGH review, finding
 *    1): no longer eligible, or unreadable, sends nothing and opens one item for a person;
 *    `createPayout` is then called through `callPaymentProvider` with the request rebuilt identically from
 *    the intent, so a repeated advance never sends a second request (an answered call replays its
 *    record, PC-8); a replayed key's advance never re-sends a call the provider did not take;
 * 3. the outcome is applied in a NEW transaction under the intent's lock: a confirmed or declined
 *    fact that needs no person runs `confirmPayoutRelease` or `failPayoutRelease` with Fixora's
 *    clock and the intent's id as `askedUnder`; everything else opens ONE reconciliation item that
 *    names the payout and its payment. Nothing is retried, and nothing releases on its own.
 */

export interface PayoutAdvanceOptions {
  /** A replayed key (Part 1 review round 2, A): a call the provider did not take is never re-sent. */
  readonly noResend?: boolean;
  /** The actor of what the advance writes; `commerce.provider-answer` by default (P3-D13). */
  readonly actor?: CommerceEventActor;
  /**
   * Part 6 (G-COM-002-8), the sweep: no provider is needed and none is called; only Fixora's call
   * record is read. A call never claimed opens `PROVIDER_CALL_NOT_SENT` (the intent stays open); a
   * recorded answer is applied or reconciled as the advance does; a call still `PENDING` past the
   * sweep's margin goes to a person as an unknown outcome, the intent open for a late webhook.
   */
  readonly recordOnly?: boolean;
  /**
   * Part 8 (G-COM-002-8), a person's `READ` (`ReconcilePayout`): nothing is sent. Fixora's call
   * record is read as the sweep reads it; a call whose outcome is unknown is then read from the
   * provider, bound to that call (`resolvePaymentCall`, ADR-0019 PC-5), on the payee's account. A
   * read-settled fact always needs a person (PC-5a B): the intent keeps its item for `CONFIRM`.
   * A payout the provider accepted and never reported on is asked about too (G-COM-002-10).
   */
  readonly read?: boolean;
}

export function differenceOf(intent: PayoutReleaseIntent, fact: PaymentProviderFact | null): Money {
  const reported = fact?.amount ?? null;
  if (reported?.currency !== intent.amount.currency) return money(0n, intent.amount.currency);
  return subtract(reported, intent.amount);
}

/** What a repeat may end with while the item it was asked from still tells the truth (G-COM-005-9). */
const REPEAT_KEEPS_ITEM: ReadonlySet<ReconciliationKind> = new Set([
  'PROVIDER_NOT_APPLIED',
  'PROVIDER_CALL_NOT_SENT',
]);
/** What says that the provider may know the payout now: "not taken" is over. */
const REPLACES_REPEATED_ITEM: ReadonlySet<ReconciliationKind> = new Set([
  'PROVIDER_OUTCOME_UNKNOWN',
  'PROVIDER_ANSWER_CONFLICT',
  'PROVIDER_FACT_REFUSED',
  'CONFIRMATION_REQUIRED',
]);

/**
 * G-COM-005-56: whether another payout of Fixora has this provider payout on record. It can be recorded once only, so
 * whatever names it for `payout` is told to a person and not applied. The unique key of the table holds two that
 * come at the same moment: the later one fails, and finds the first one when it comes again.
 */
export async function isRecordedElsewhere(
  runtime: PayoutRuntime,
  tx: Transaction,
  payout: Payout,
  provider: string,
  providerReference: string | null,
): Promise<boolean> {
  if (providerReference === null) return false;
  const holder = await runtime.payoutRecords.loadPayoutOfReference(tx, provider, providerReference);
  return holder !== undefined && holder.id !== payout.id;
}

/** One item per intent (Part 1 D-5): an intent already holding one keeps it. */
export async function openItem(
  runtime: PayoutRuntime,
  tx: Transaction,
  intent: PayoutReleaseIntent,
  payout: Payout,
  kind: ReconciliationKind,
  options: {
    readonly resolve: boolean;
    readonly actor: CommerceEventActor;
    readonly fact?: PaymentProviderFact | null;
    /** Part 5 (G-COM-002-8): the provider event whose fact opened the item. */
    readonly providerEventId?: string;
  },
): Promise<AdvanceOutcome> {
  let itemId = intent.reconciliationItemId;
  const facts: CommerceFact[] = [];
  if (itemId === null && intent.repeat !== null && REPEAT_KEEPS_ITEM.has(kind)) {
    // G-COM-005-9: nothing new is known about the payout, so the item it was repeated from stays
    const open = await runtime.reconciliation.findOpenItemOfOperation(
      tx,
      intent.operationId,
      'PROVIDER_NOT_APPLIED',
    );
    if (open !== undefined) {
      await runtime.releaseIntents.linkReleaseItem(tx, intent.operationId, open);
      itemId = open;
    }
  }
  if (itemId === null) {
    const item = await runtime.reconciliation.createReconciliationItem(tx, {
      id: runtime.newId(),
      kind,
      paymentId: payout.paymentId,
      payoutId: payout.id,
      ...(options.providerEventId === undefined
        ? {}
        : { providerEventId: options.providerEventId }),
      difference: differenceOf(intent, options.fact ?? null),
      detectedAt: runtime.clock(),
    });
    const link = await runtime.releaseIntents.linkReleaseItem(tx, intent.operationId, item.id);
    // the intent is read FOR UPDATE first, so another writer linking meanwhile is a defect
    if (!link.linked) throw new AppError(COMMERCE_WRITE_CONFLICT);
    // PR #579 HIGH review, finding 2: the item names its operation, so ResolveReconciliationItem
    // finds the release intent and refuses to close the item while that intent is open
    await runtime.reconciliation.recordItemOperation(tx, item.id, intent.operationId);
    itemId = item.id;
    facts.push({ kind: 'RECONCILIATION_ITEM_OPENED', reconciliationItemId: item.id });
    // G-COM-005-9: the new item takes over from "not taken", which no longer holds
    if (REPLACES_REPEATED_ITEM.has(kind)) await closeRepeatedItem(runtime, tx, intent);
  } else if (options.providerEventId !== undefined) {
    // G-COM-005-15: whoever loaded the page before this report has not seen it
    await runtime.reconciliation.reportJoinedItem(tx, itemId, options.providerEventId);
  }
  if (options.resolve) {
    await runtime.releaseIntents.resolveReleaseIntent(tx, intent.operationId, {
      resolution: 'RECONCILIATION',
      resolvedAt: runtime.clock(),
    });
  }
  await handOver(runtime, tx, 'ReleasePayout', [], options.actor, facts);
  return Object.freeze({
    kind: 'RECONCILIATION',
    reconciliationKind: kind,
    reconciliationItemId: itemId,
    resolved: options.resolve,
  });
}

/** An item of its own for a release already resolved: it names the payout and the release's call. */
export async function openItemForRelease(
  runtime: PayoutRuntime,
  tx: Transaction,
  release: { readonly intent: PayoutReleaseIntent; readonly payout: Payout },
  kind: ReconciliationKind,
  options: {
    readonly actor: CommerceEventActor;
    readonly fact?: PaymentProviderFact | null;
    readonly providerEventId?: string;
    /** The difference of an item shown again (G-COM-005-9), instead of the fact's. */
    readonly difference?: Money;
  },
): Promise<string> {
  const item = await runtime.reconciliation.createReconciliationItem(tx, {
    id: runtime.newId(),
    kind,
    paymentId: release.payout.paymentId,
    payoutId: release.payout.id,
    ...(options.providerEventId === undefined ? {} : { providerEventId: options.providerEventId }),
    difference: options.difference ?? differenceOf(release.intent, options.fact ?? null),
    detectedAt: runtime.clock(),
  });
  await runtime.reconciliation.recordItemOperation(tx, item.id, release.intent.operationId);
  await handOver(runtime, tx, 'ReleasePayout', [], options.actor, [
    { kind: 'RECONCILIATION_ITEM_OPENED', reconciliationItemId: item.id },
  ]);
  return item.id;
}

/**
 * FIX-COM-002 Part 14 (P14-D1, P14-D2; ADR-0019 PC-9; `answerOnResolvedIntent` of the payment side):
 * what a call's outcome does to a release resolved meanwhile, under the release's lock the caller
 * holds. A conflict the payments package reported, a call the provider did not take, or a final
 * answer that disagrees with what was applied opens ONE item for a person. Nothing is moved and
 * nothing is sent; an answer that agrees, is unknown, or is pending about the same payout changes
 * nothing.
 */
async function answerOnResolvedRelease(
  runtime: PayoutRuntime,
  tx: Transaction,
  intent: PayoutReleaseIntent,
  outcome: CallOutcome,
  actor: CommerceEventActor,
): Promise<void> {
  // G-COM-002-13: marked with what is done about it, and never compared twice
  if (
    outcome.kind === 'RESULT' &&
    (await markAnswerCompared(tx, intent.operationId, outcome)) === 'SEEN'
  ) {
    return;
  }
  await compareOnResolvedRelease(runtime, tx, intent, outcome, actor);
}

/** The comparison itself; the caller holds the release's lock and has marked the answer. True when an item tells a person. */
export async function compareOnResolvedRelease(
  runtime: PayoutRuntime,
  tx: Transaction,
  intent: PayoutReleaseIntent,
  outcome: CallOutcome,
  actor: CommerceEventActor,
): Promise<boolean> {
  if (outcome.kind !== 'RESULT') return false;
  const payout = await runtime.payoutRecords.loadPayout(tx, intent.payoutId);
  if (payout === undefined) throw new Error('payout advance: the intent names no payout');
  const release = { intent, payout };
  const disagrees =
    outcome.conflict ||
    (intent.resolution === 'APPLIED' &&
      (await answerDisagrees(runtime, tx, release, outcome.result)));
  if (!disagrees) return false;
  const kind = 'PROVIDER_ANSWER_CONFLICT';
  // one item, whoever compared first (the caller holds the release's lock)
  const open = await runtime.reconciliation.findOpenItemOfOperation(tx, intent.operationId, kind);
  if (open !== undefined) return true;
  await openItemForRelease(runtime, tx, release, kind, {
    actor,
    fact: 'fact' in outcome.result ? outcome.result.fact : null,
  });
  return true;
}

/** Whether the call's own answer disagrees with what an applied release recorded. */
export async function answerDisagrees(
  runtime: PayoutRuntime,
  tx: Transaction,
  release: { readonly intent: PayoutReleaseIntent; readonly payout: Payout },
  result: PaymentCallResult,
): Promise<boolean> {
  const { intent, payout } = release;
  // the provider says it did not take a call whose step was applied
  if (result.status === 'NOT_APPLIED') return true;
  const attempts = await runtime.releaseIntents.listReleaseIntents(tx, payout.id);
  const replaced = attempts.at(-1)?.operationId !== intent.operationId;
  if (result.status === 'PENDING') {
    // review MAJOR 1: "pending" is no result, but it names the payout the provider took. Another one
    // than the reports were about may still pay. A retry cleared the payout's reference, so a replaced
    // attempt is compared with the reports that were applied to it
    const { provider, operationId } = intent;
    const named = replaced
      ? await runtime.providerEvents.appliedPayoutReferences(tx, { provider, operationId })
      : [payout.providerPayoutReference];
    return named.length === 0 || named.some((reference) => reference !== result.providerReference);
  }
  if (result.status !== 'SUCCEEDED' && result.status !== 'DECLINED') return false;
  const { fact } = result;
  // a fact from a read or a late report is not the call's own answer (it always needs a person)
  if (fact?.origin.kind !== 'PROVIDER_RESPONSE') return false;
  if (replaced) {
    // an attempt a retry replaced ended in failure (P10-D5); the payout belongs to the later one
    return fact.outcome !== 'DECLINED';
  }
  const evidence = {
    fact: {
      evidence: fact,
      source: { kind: 'PROVIDER_RESPONSE' as const, operationId: fact.origin.operationId },
    },
    askedUnder: intent.operationId,
  };
  try {
    const compared =
      fact.outcome === 'DECLINED'
        ? failPayoutRelease(payout, evidence)
        : confirmPayoutRelease(payout, evidence);
    return compared.outcome !== 'ALREADY_APPLIED';
  } catch (error) {
    if (asksReconciliation(error)) return true;
    throw error;
  }
}

/**
 * G-COM-005-9: "not taken" is the one answer a call may be sent again after, so the one that can be
 * out of date when it is applied. Under the request's lock, which the claim of every send takes too,
 * the call record is read again: what it says now counts. `undefined`, and nothing is changed, when
 * - the call was sent again since: that attempt's answer is still to come, or has its own advance; or
 * - a person asked for a repeat that did not go out yet, and "not taken" is still the earlier
 *   attempt's answer. Only the sweep (`recordOnly`), after its margin, ends such a repeat.
 */
async function notTakenNow(
  tx: Transaction,
  intent: PayoutReleaseIntent,
  outcome: CallOutcome,
  recordOnly: boolean,
): Promise<CallOutcome | undefined> {
  if (outcome.kind !== 'RESULT' || outcome.conflict || outcome.result.status !== 'NOT_APPLIED') {
    return outcome;
  }
  const { operationId, repeat, resolution } = intent;
  const now = await readPaymentCall(tx, operationId);
  if (now?.status !== 'NOT_APPLIED') return undefined;
  if (
    !recordOnly &&
    resolution === null &&
    repeat !== null &&
    !(await isRepeatSent(tx, repeat, operationId))
  ) {
    return undefined;
  }
  return Object.freeze({ ...outcome, result: now });
}

export async function applyPayoutOutcome(
  runtime: PayoutRuntime,
  tx: Transaction,
  operationId: string,
  settled: CallOutcome,
  actor: CommerceEventActor,
  recordOnly = false,
): Promise<AdvanceOutcome> {
  const intent = await runtime.releaseIntents.lockReleaseIntent(tx, operationId);
  if (intent === undefined) throw new Error('payout advance: the intent vanished');
  const outcome = await notTakenNow(tx, intent, settled, recordOnly);
  if (outcome === undefined) {
    return intent.resolution === null
      ? IN_PROGRESS_ELSEWHERE
      : Object.freeze({ kind: 'RESOLVED', resolution: intent.resolution });
  }
  // a later answer about a resolved intent reaches a person only (G-COM-002-8; Part 14)
  if (intent.resolution !== null) {
    await answerOnResolvedRelease(runtime, tx, intent, outcome, actor);
    return Object.freeze({ kind: 'RESOLVED', resolution: intent.resolution });
  }
  // G-COM-002-13: marked in the transaction that applies the answer or hands it to a person
  if (outcome.kind === 'RESULT') await markAnswerCompared(tx, operationId, outcome);
  const payout = await runtime.payoutRecords.loadPayout(tx, intent.payoutId);
  if (payout === undefined) throw new Error('payout advance: the intent names no payout');
  const item = (kind: ReconciliationKind, resolve: boolean, fact?: PaymentProviderFact | null) =>
    openItem(runtime, tx, intent, payout, kind, { resolve, actor, fact: fact ?? null });
  if (outcome.kind === 'MISMATCH') return item('PROVIDER_CALL_MISMATCH', true);
  if (outcome.kind === 'IN_PROGRESS')
    return Object.freeze({ kind: 'WAITING', reason: 'IN_PROGRESS' });
  if (outcome.kind === 'RECONCILE') {
    return item(
      'PROVIDER_OUTCOME_UNKNOWN',
      false,
      outcome.result.status === 'UNKNOWN' ? outcome.result.fact : null,
    );
  }
  if (outcome.conflict) return item('PROVIDER_ANSWER_CONFLICT', true);
  const result = outcome.result;
  // G-COM-005-9: an earlier attempt's outcome is still unknown: the request stays open for a report
  if (await isLaterAttemptTurnedDown(tx, operationId, result)) {
    return item('PROVIDER_NOT_APPLIED', false);
  }
  switch (result.status) {
    case 'PENDING':
      // the sweep: nothing settled the pending call within the margin; a person looks
      if (recordOnly) return item('PROVIDER_OUTCOME_UNKNOWN', false);
      return Object.freeze({ kind: 'WAITING', reason: 'PENDING' });
    case 'NOT_APPLIED':
      // not taken, or refused: a person decides what follows; nothing is sent again here
      return item('PROVIDER_NOT_APPLIED', true);
    case 'UNKNOWN':
      return item('PROVIDER_OUTCOME_UNKNOWN', false, result.fact);
    case 'SUCCEEDED':
    case 'DECLINED':
      break;
  }
  const fact = result.fact;
  if (fact === null) throw new Error('payout advance: a money call answered without a fact');
  // ADR-0019 PC-5a option B: a fact that settles a lost answer waits for a person
  if (fact.needsConfirmation) return item('CONFIRMATION_REQUIRED', false, fact);
  if (await isRecordedElsewhere(runtime, tx, payout, intent.provider, fact.providerReference)) {
    return item('PROVIDER_ANSWER_CONFLICT', true, fact);
  }
  // the rule takes the fact with how it reached Commerce (review C6): the call's own answer here; a
  // fact from an event or a read always needs a person and stopped above
  const evidence = {
    evidence: fact,
    source: {
      kind: 'PROVIDER_RESPONSE' as const,
      operationId: fact.origin.kind === 'PROVIDER_RESPONSE' ? fact.origin.operationId : operationId,
    },
  };
  let applied;
  try {
    applied =
      fact.outcome === 'DECLINED'
        ? failPayoutRelease(payout, { fact: evidence, askedUnder: intent.operationId })
        : confirmPayoutRelease(payout, { fact: evidence, askedUnder: intent.operationId });
  } catch (error) {
    if (isWriteConflict(error)) throw error;
    // the FIX-COM-003 hand-off: a refusal on a provider path records the fact for a person
    if (asksReconciliation(error)) return item('PROVIDER_FACT_REFUSED', true, fact);
    throw error;
  }
  await resolveApplied(runtime, tx, intent);
  if (applied.outcome === 'ALREADY_APPLIED') return Object.freeze({ kind: 'ALREADY_APPLIED' });
  const saved = await runtime.payoutRecords.savePayout(tx, applied.change);
  await handOver(runtime, tx, 'ReleasePayout', applied.transitions, actor);
  // FIX-COM-004 D-6: an answer applied with nobody confirming it is audited under the system actor
  await runtime.audit(tx, {
    actor: { type: actor.type, id: actor.id },
    action: 'payout.provider-answer.apply',
    resource: { type: 'payout', id: payout.id },
    before: { state: payout.state, version: payout.version },
    after: { state: saved.state, version: saved.version, operation_id: operationId },
  });
  return Object.freeze({ kind: 'APPLIED', transitions: applied.transitions });
}

/** The release's call, rebuilt identically from the intent (PC-3), or its resolution. */
async function prepare(
  runtime: PayoutRuntime,
  tx: Transaction,
  operationId: string,
): Promise<
  | { readonly kind: 'RESOLVED'; readonly resolution: 'APPLIED' | 'RECONCILIATION' }
  | { readonly kind: 'CALL'; readonly request: PaymentCallRequest; readonly provider: string }
> {
  const intent = await runtime.releaseIntents.loadReleaseIntent(tx, operationId);
  if (intent === undefined) throw new TypeError('advancePayoutRelease: no intent under this id');
  if (intent.resolution !== null) return { kind: 'RESOLVED', resolution: intent.resolution };
  const reference = await runtime.payeeReferences.loadPayeeReferenceById(
    tx,
    intent.payeeProviderReferenceId,
  );
  if (reference === undefined)
    throw new Error('advancePayoutRelease: the payee reference vanished');
  return {
    kind: 'CALL',
    provider: intent.provider,
    request: {
      operation: 'createPayout',
      input: {
        operationId,
        payeeReference: reference.providerPayeeReference,
        amount: intent.amount,
      },
    },
  };
}

/** Trust & Risk or the provider gave no answer: no reason to say that the payout may not go. */
const UNANSWERED: ReadonlySet<EligibilityReason> = new Set([
  'CLAIM_STATUS_UNKNOWN',
  'RISK_HOLD_UNKNOWN',
  'PAYEE_STATUS_UNKNOWN',
]);

/** The company a release request pays. */
async function payeeOfRequest(runtime: PayoutRuntime, operationId: string): Promise<PayeeAt> {
  const intent = await requireDatabase(runtime).transaction((tx) =>
    runtime.releaseIntents.loadReleaseIntent(tx, operationId),
  );
  if (intent === undefined) throw new Error('payout advance: the intent vanished');
  return intent;
}

/**
 * The request about to be sent, as the check of the earlier ones reads it, for whoever repeated it last
 * (`repeatRefusal` asks about the releaser too). `resent`: it was sent before.
 */
const askedFor = (intent: PayoutReleaseIntent, resent: boolean) => ({
  payoutId: intent.payoutId,
  userId: intent.repeat?.askedByUserId ?? intent.askedByUserId,
  except: intent.operationId,
  resent,
});

/**
 * PR #579 HIGH review, finding 1 (ADR-0019 PC-5a, PC-9; as the payment advance's chargeability
 * check): immediately before a call is SENT (none recorded yet, or a re-send of one the provider did
 * not take), the release rule and the eligibility facts are read again, outside the send. A claim,
 * a dispute, a refund or a risk hold that appeared after the release committed (an after-commit step
 * that never ran, then a replayed key) sends nothing: the intent is handed to a person and closed
 * (`PROVIDER_CALL_NOT_SENT`). A read that fails sends nothing and leaves the intent open with its
 * item (fail closed); so does a claim or risk read Trust & Risk did not answer, when that is the only
 * thing against the payout (G-COM-004-3 review): not knowing is no reason to end the request. A call already recorded sends nothing here, so its answer is still applied.
 * The close re-reads the call record under the intent's lock, and the send's claim re-checks the
 * intent under the same lock, so two overlapping advances never close an intent whose call was sent
 * (FIX-COM-002 P3-7, `callRecordedSince` and `intentStillOpen` in `advance.ts`).
 * G-COM-002-7: the provider is asked about the company's account at this very moment, and only this answer
 * counts: a stored one, however recent, lets no payout go. One that is not active also tells a person
 * about the company. Without an answer a request that was never tried ends too, unlike after an
 * unanswered claim or risk read: nothing was sent, and only a request that ended can be started again by
 * staff (`StartPayoutAgain`), with every check. Left open, it would wait for the one person who released
 * it. A request that was tried before is never ended for a missing answer, but for a repeat, as before.
 */
async function withholdIfNotEligible(
  runtime: PayoutRuntime,
  operationId: string,
  actor: CommerceEventActor,
): Promise<AdvanceOutcome | undefined> {
  const database = requireDatabase(runtime);
  const recorded = await database.transaction((tx) => readPaymentCall(tx, operationId));
  const sends = recorded === undefined || (recorded.status === 'NOT_APPLIED' && recorded.retryable);
  if (!sends) return undefined;
  let state: 'ELIGIBLE' | 'NOT_ELIGIBLE' | 'UNKNOWN';
  let payeeStops = false;
  try {
    // only this answer counts: one that takes too long is no answer, and a stored one is never used
    const asked = await askPayeeStatusInTime(runtime, await payeeOfRequest(runtime, operationId));
    state = await database.transaction(async (tx) => {
      const intent = await runtime.releaseIntents.loadReleaseIntent(tx, operationId);
      if (intent === undefined) throw new Error('payout advance: the intent vanished');
      const payout = await runtime.payoutRecords.loadPayout(tx, intent.payoutId);
      if (payout === undefined) throw new Error('payout advance: the intent names no payout');
      // the rule is read for the person whose release asked, as the release itself read it
      const rule = await releaseRuleOf(runtime, payout, {
        type: 'user',
        userId: intent.repeat?.askedByUserId ?? intent.askedByUserId,
      });
      const facts = Object.freeze({
        ...(await eligibilityFactsOf(runtime, tx, payout)),
        payeeActive: asked === 'UNANSWERED' ? null : asked === 'ACTIVE',
      });
      const { eligible, reasons } = evaluatePayoutEligibility(payout, facts, rule, runtime.clock());
      payeeStops = reasons.includes('PAYEE_NOT_ACTIVE');
      // the order matters: what is known refuses for good, before an unanswered read may wait.
      // 1. a known reason
      if (reasons.some((reason) => !UNANSWERED.has(reason))) return 'NOT_ELIGIBLE';
      // G-COM-005-7: a dispute that no payment has may be about this payout. The request ends, so that staff
      // can start the payout again once a person has looked at the dispute
      if (await runtime.reconciliation.hasUnmatchedDispute(tx)) return 'NOT_ELIGIBLE';
      // 2. G-COM-005-4: a dispute may be reported, and its item closed by the releaser, since the
      // release, and the same for an item about a refund (G-COM-005-28); asked again later, the same person is still refused, so an open claim or risk
      // question does not keep the request waiting
      const { repeat } = intent;
      // of a repeat, the next rule judges both people (G-COM-005-23)
      if (
        repeat === null &&
        (await closedItemHoldingPayout(runtime, tx, payout.paymentId, intent.askedByUserId))
      ) {
        return 'NOT_ELIGIBLE';
      }
      // OD-COM-002-06: nor may one who sends it have had a hand in setting up the company's account
      if (await wasSetUpBySender(runtime, tx, intent)) return 'NOT_ELIGIBLE';
      if (repeat !== null && (await repeatRefusal(runtime, tx, intent, payout, repeat)) !== null) {
        return 'NOT_ELIGIBLE';
      }
      // 3. Part 14 (P14-D3): an earlier attempt's answer may have contradicted its failure since the
      // retry; known too, so it comes before an unanswered read: the first payout may have been made
      if (await earlierAnswerInConflict(runtime, tx, payout.id)) return 'NOT_ELIGIBLE';
      // G-COM-002-19, G-COM-005-9 (C, D): nor may an earlier request still turn out to have paid
      if (
        (await earlierRequestsRefuse(runtime, tx, askedFor(intent, recorded !== undefined))) !==
        undefined
      ) {
        return 'NOT_ELIGIBLE';
      }
      if (eligible) return 'ELIGIBLE';
      // 4. G-COM-002-7: the provider gave no answer about the company. The request ends only when no call
      // of it was ever recorded, so nothing can have been sent; the close looks again under its lock
      if (recorded === undefined && reasons.includes('PAYEE_STATUS_UNKNOWN')) return 'NOT_ELIGIBLE';
      // 5. G-COM-004-3: only reads that gave no answer are left
      return 'UNKNOWN';
    });
  } catch {
    state = 'UNKNOWN';
  }
  if (state === 'ELIGIBLE') return undefined;
  return database.transaction(async (tx) => {
    const intent = await runtime.releaseIntents.lockReleaseIntent(tx, operationId);
    if (intent === undefined) throw new Error('payout advance: the intent vanished');
    if (intent.resolution !== null) {
      return Object.freeze({ kind: 'RESOLVED' as const, resolution: intent.resolution });
    }
    // FIX-COM-002 P3-7: another advance of this intent claimed a call since the read above; its
    // answer is applied to the open intent, so nothing is closed or opened here
    if (await callRecordedSince(tx, operationId)) return IN_PROGRESS_ELSEWHERE;
    const payout = await runtime.payoutRecords.loadPayout(tx, intent.payoutId);
    if (payout === undefined) throw new Error('payout advance: the intent names no payout');
    if (payeeStops) await tellOfPayee(runtime, tx, payout, 'ReleasePayout', actor);
    return openItem(runtime, tx, intent, payout, 'PROVIDER_CALL_NOT_SENT', {
      // a repeat never waits and goes out later by itself: a person asks again (G-COM-005-9)
      resolve: state === 'NOT_ELIGIBLE' || intent.repeat !== null,
      actor,
    });
  });
}

/** The claim's check of the refunds, under the payment's lock (after the requests', as everywhere). */
async function refundTakesPart(
  runtime: PayoutRuntime,
  tx: Transaction,
  payoutId: string,
): Promise<boolean> {
  const payout = await runtime.payoutRecords.loadPayout(tx, payoutId);
  const payment =
    payout === undefined ? undefined : await runtime.payments.lockPayment(tx, payout.paymentId);
  if (payment === undefined) throw new Error('payout advance: the payout names no payment');
  return (await refundsThatMayTakeMoney(runtime, tx, payment)).length > 0;
}

/**
 * `advancePayoutRelease` (P3-D7). Must run outside any transaction (`callPaymentProvider` refuses
 * inside one). A write conflict re-reads and re-runs the rule once, then hands the fact to a person.
 */
export async function advancePayoutRelease(
  runtime: PayoutRuntime,
  operationId: string,
  options: PayoutAdvanceOptions = {},
): Promise<AdvanceOutcome> {
  if (getContext() !== undefined) return advanceInContext(runtime, operationId, options);
  return runWithContext({ correlation_id: runtime.newId() }, () =>
    advanceInContext(runtime, operationId, options),
  );
}

async function advanceInContext(
  runtime: PayoutRuntime,
  operationId: string,
  options: PayoutAdvanceOptions,
): Promise<AdvanceOutcome> {
  const database = requireDatabase(runtime);
  const recordOnly = options.recordOnly === true;
  const actor = options.actor ?? PROVIDER_ANSWER_ACTOR;
  const read = options.read === true;
  if (recordOnly || read) {
    const providers = read ? requireProviders(runtime) : undefined;
    if (providers !== undefined) {
      const asked = await askAboutSilentPayout(runtime, providers, operationId, actor);
      if (asked !== undefined) return asked;
    }
    const resolution = await database.transaction(async (tx) => {
      const intent = await runtime.releaseIntents.loadReleaseIntent(tx, operationId);
      if (intent === undefined)
        throw new TypeError('advancePayoutRelease: no intent under this id');
      return intent.resolution;
    });
    if (resolution !== null) return Object.freeze({ kind: 'RESOLVED' as const, resolution });
    const recorded = await recordedOutcome(runtime, operationId);
    if (recorded === undefined) {
      // never claimed, so never sent (PC-3); the sweep sends nothing. The intent stays open, so the
      // answer of a call still on its way is applied, not lost
      return database.transaction(async (tx) => {
        const intent = await runtime.releaseIntents.lockReleaseIntent(tx, operationId);
        if (intent === undefined) throw new Error('payout advance: the intent vanished');
        if (intent.resolution !== null) {
          return Object.freeze({ kind: 'RESOLVED' as const, resolution: intent.resolution });
        }
        const payout = await runtime.payoutRecords.loadPayout(tx, intent.payoutId);
        if (payout === undefined) throw new Error('payout advance: the intent names no payout');
        return openItem(runtime, tx, intent, payout, 'PROVIDER_CALL_NOT_SENT', {
          resolve: false,
          actor,
        });
      });
    }
    if (providers === undefined || recorded.kind !== 'RECONCILE') {
      return applySettled(runtime, operationId, recorded, actor, recordOnly);
    }
    return applySettled(
      runtime,
      operationId,
      await readUnknownRelease(runtime, providers, operationId, recorded),
      actor,
      false,
    );
  }
  const providers = requireProviders(runtime);
  const prepared = await database.transaction((tx) => prepare(runtime, tx, operationId));
  if (prepared.kind === 'RESOLVED') return Object.freeze(prepared);
  if (prepared.provider !== providers.provider) {
    throw new TypeError('advancePayoutRelease: the composed provider is not the payout provider');
  }
  let outcome: CallOutcome;
  const recorded =
    options.noResend === true
      ? await database.transaction((tx) => readPaymentCall(tx, operationId))
      : undefined;
  if (recorded?.status === 'NOT_APPLIED') {
    // the replay path never re-sends: the record answers
    outcome = Object.freeze({ kind: 'RESULT', result: recorded, replayed: true, conflict: false });
  } else {
    const context = {
      correlationId: getContext()?.correlation_id ?? operationId,
      cancellation: NEVER_CANCELLED,
    };
    const withheld = await withholdIfNotEligible(runtime, operationId, actor);
    if (withheld !== undefined) return withheld;
    outcome = await callPaymentProvider(database, providers, prepared.request, context, {
      beforeSend: async (tx) => {
        // G-COM-005-7: before every other lock, as the report of a dispute takes it
        await runtime.reconciliation.lockDisputeReports(tx, 'SEND');
        // G-COM-002-20: every request of the payout is locked before anything is read. A report about
        // one of them holds its lock until it is saved (`lockRequestsOfHeldReport`), so the checks
        // below see it. Oldest first, as every command that locks more than one
        const asked = await runtime.releaseIntents.loadReleaseIntent(tx, operationId);
        if (asked !== undefined) {
          await lockReleaseRequests(runtime, tx, asked.payoutId);
          // part 3: and the company, whose report may name none of them (`lockCompanyOfHeldReport`)
          await runtime.payeeReferences.lockPayoutReports(tx, asked.payeeProviderReferenceId);
        }
        await intentStillOpen((claim) =>
          runtime.releaseIntents.lockReleaseIntent(claim, operationId),
        )(tx);
        if (await runtime.reconciliation.hasUnmatchedDispute(tx)) throw new SendWithheld();
        // Part 14 (P14-D3): once more in the claim itself, the last moment before the send
        const intent = await runtime.releaseIntents.loadReleaseIntent(tx, operationId);
        if (intent !== undefined && (await earlierAnswerInConflict(runtime, tx, intent.payoutId))) {
          throw new SendWithheld();
        }
        if (intent !== undefined && (await wasSetUpBySender(runtime, tx, intent))) {
          throw new SendWithheld();
        }
        // G-COM-005-9: the window and every other condition of a repeat, on Fixora's own records
        if (intent !== undefined && intent.repeat !== null) {
          const payout = await runtime.payoutRecords.loadPayout(tx, intent.payoutId);
          if (
            payout === undefined ||
            !(await isRepeatsOwnAttempt(tx, intent.repeat, operationId)) ||
            (await repeatRefusal(runtime, tx, intent, payout, intent.repeat)) !== null
          ) {
            throw new SendWithheld();
          }
        }
        // G-COM-002-19, G-COM-005-9 (C, D): the same for a request that may still turn out to have paid
        // the claim has counted the attempt about to go out, so a first send reads one
        const attempts = (await readPaymentCallStanding(tx, operationId))?.attempts ?? 0;
        if (
          intent !== undefined &&
          (await earlierRequestsRefuse(runtime, tx, askedFor(intent, attempts > 1))) !== undefined
        ) {
          throw new SendWithheld();
        }
        // G-COM-005-28: a refund left out because it took nothing may be reported as paid at any moment.
        // Such a report, a read and a new refund lock the payment before they are recorded: each is seen
        // here, or comes after the claim
        if (intent !== undefined && (await refundTakesPart(runtime, tx, intent.payoutId))) {
          throw new SendWithheld();
        }
      },
    }).catch(answerWithheld);
    if (isWithheld(outcome)) {
      // FIX-COM-002 P3-7: closed by another advance before this claim; nothing was sent
      const closed = await database.transaction((tx) => prepare(runtime, tx, operationId));
      if (closed.kind === 'RESOLVED') return Object.freeze(closed);
      // Part 14: withheld for the conflict that appeared since the check above; the same check now
      // closes the request with an item. If a person closed the conflict in between, nothing was sent
      // and the request waits: a repeated key or the sweep looks at it again
      return (await withholdIfNotEligible(runtime, operationId, actor)) ?? IN_PROGRESS_ELSEWHERE;
    }
  }
  return applySettled(runtime, operationId, outcome, actor, false);
}

/**
 * A person's READ of a payout the provider accepted and never reported on (G-COM-002-10; ADR-0019
 * PC-5, amendment 2026-12-24), of a stuck one whose answers disagree (G-COM-005-9), or of a request whose
 * reports contradict each other (G-COM-005-19; the read is kept under this person's id): the provider's record of exactly that payout, read outside any
 * transaction and kept beside the call record. Nothing moves: a finding waits for `CONFIRM`, with
 * the item a person already holds or one opened here. `undefined` when the payout is not one that
 * may be asked about; the ordinary READ then answers.
 */
async function askAboutSilentPayout(
  runtime: PayoutRuntime,
  providers: RegisteredPaymentProviders,
  operationId: string,
  actor: CommerceEventActor,
): Promise<AdvanceOutcome | undefined> {
  const database = requireDatabase(runtime);
  const load = async (
    tx: Transaction,
    lock: boolean,
  ): Promise<
    | {
        readonly intent: PayoutReleaseIntent;
        readonly payout: Payout;
        readonly about: PayoutReadWay;
      }
    | undefined
  > => {
    const intent = lock
      ? await runtime.releaseIntents.lockReleaseIntent(tx, operationId)
      : await runtime.releaseIntents.loadReleaseIntent(tx, operationId);
    if (intent === undefined) throw new TypeError('advancePayoutRelease: no intent under this id');
    const payout = await runtime.payoutRecords.loadPayout(tx, intent.payoutId);
    if (payout === undefined) throw new Error('payout advance: the intent names no payout');
    const about = await readWayOf(runtime, tx, payout, intent);
    return about === undefined ? undefined : { intent, payout, about };
  };
  const found = await database.transaction((tx) => load(tx, false));
  if (found === undefined) return undefined;
  const { about } = found;
  const reader = actor.type === 'user' ? actor.id : undefined;
  if (about.way === 'OUTCOME' && reader === undefined) {
    throw new TypeError('advancePayoutRelease: this read needs the person who asked');
  }
  const context = {
    correlationId: getContext()?.correlation_id ?? operationId,
    cancellation: NEVER_CANCELLED,
  };
  const keepWith = (tx: Transaction, kept: KeptPayoutRead): Promise<void> =>
    about.way === 'OUTCOME' && reader !== undefined
      ? runtime.payoutReviews.recordRead(tx, {
          providerReadId: kept.id,
          payoutId: found.payout.id,
          operationId,
          finding: kept.finding,
          paidReference: kept.paidReference,
          readAt: kept.readAt,
          readOrder: kept.readOrder,
          readByUserId: reader,
        })
      : Promise.resolve();
  const { basis } = about;
  let read: SilentPayoutReadOutcome;
  if (basis === undefined) {
    read = await readSilentPayout(database, providers, operationId, context);
  } else if (readsWholeList(basis)) {
    const { intent } = found;
    const payee = await database.transaction((tx) =>
      runtime.payeeReferences.loadPayeeReferenceById(tx, intent.payeeProviderReferenceId),
    );
    if (payee === undefined) throw new Error('payout advance: the intent names no account');
    const account = { payeeReference: payee.providerPayeeReference, notBefore: intent.askedAt };
    read = await readPayoutByList(
      database,
      providers,
      operationId,
      basis,
      account,
      context,
      keepWith,
    );
  } else {
    read = await readStuckPayout(database, providers, operationId, basis, context, keepWith);
  }
  if (read.kind === 'NOT_ACCEPTED') return undefined;
  if (read.failureCode !== null) reportUnsettledRead(runtime, read.failureCode);
  if (basis !== undefined && read.shownNotFailed) {
    const itemId = await tellOfLateRead(runtime, operationId, actor);
    if (itemId !== undefined) {
      return Object.freeze({
        kind: 'RECONCILIATION' as const,
        reconciliationKind: 'PROVIDER_ANSWER_CONFLICT' as const,
        reconciliationItemId: itemId,
        resolved: false,
      });
    }
  }
  if (read.finding === 'NOTHING') return Object.freeze({ kind: 'WAITING', reason: 'PENDING' });
  return database.transaction(async (tx) => {
    const release = await load(tx, true);
    // a report applied while the provider was read: nothing is left to confirm
    if (release === undefined) return Object.freeze({ kind: 'ALREADY_APPLIED' as const });
    const itemId =
      (release.about.basis === undefined
        ? await openSilenceItem(runtime, tx, release.intent)
        : await openItemOfRelease(runtime, tx, operationId)) ??
      (await openItemForRelease(runtime, tx, release, 'CONFIRMATION_REQUIRED', { actor }));
    return Object.freeze({
      kind: 'RECONCILIATION' as const,
      reconciliationKind: 'CONFIRMATION_REQUIRED' as const,
      reconciliationItemId: itemId,
      resolved: false,
    });
  }, AFTER_OUTSIDE);
}

/**
 * G-COM-005-9: a read that showed a payout pending or paid and ended after a colleague confirmed that
 * all had failed. The retry is refused from then on, so one item tells a person why. `undefined` when
 * the payout is still stuck (its own item is open) or nobody confirmed a failure.
 */
async function tellOfLateRead(
  runtime: PayoutRuntime,
  operationId: string,
  actor: CommerceEventActor,
): Promise<string | undefined> {
  return requireDatabase(runtime).transaction(async (tx) => {
    const intent = await runtime.releaseIntents.lockReleaseIntent(tx, operationId);
    if (intent === undefined) throw new TypeError('advancePayoutRelease: no intent under this id');
    const payout = await runtime.payoutRecords.loadPayout(tx, intent.payoutId);
    if (payout === undefined) throw new Error('payout advance: the intent names no payout');
    if (await isStuck(runtime, tx, payout, intent)) return undefined;
    if (!(await payoutFailureInDoubt(runtime, tx, intent))) return undefined;
    return (
      (await openItemOfRelease(runtime, tx, operationId)) ??
      (await openItemForRelease(runtime, tx, { intent, payout }, 'PROVIDER_ANSWER_CONFLICT', {
        actor,
      }))
    );
  }, AFTER_OUTSIDE);
}

/** A read the provider did not answer: counted and logged by its stable code, never an id. */
function reportUnsettledRead(runtime: PayoutRuntime, code: string): void {
  try {
    runtime.logger.warn('commerce: a bound status read did not settle the payout call', {
      operation: 'ReconcilePayout',
      error_code: code,
    });
    runtime.counter.add(1, {
      operation: 'ReconcilePayoutRead',
      result: 'unsettled',
      error_code: code,
    });
  } catch {
    // telemetry never fails the work it observes
  }
}

/**
 * A person's READ of a release whose outcome is unknown (Part 8): the provider's own record of that
 * call, read outside any transaction with the payee's account as its scope. A read the provider
 * could not answer settles nothing (ADR-0019 PC-5); a defect throws.
 */
async function readUnknownRelease(
  runtime: PayoutRuntime,
  providers: RegisteredPaymentProviders,
  operationId: string,
  recorded: CallOutcome,
): Promise<CallOutcome> {
  const database = requireDatabase(runtime);
  const scope = await database.transaction(async (tx) => {
    const intent = await runtime.releaseIntents.loadReleaseIntent(tx, operationId);
    const reference =
      intent === undefined
        ? undefined
        : await runtime.payeeReferences.loadPayeeReferenceById(tx, intent.payeeProviderReferenceId);
    return reference === undefined ? {} : { accountReference: reference.providerPayeeReference };
  });
  let resolved: Awaited<ReturnType<typeof resolvePaymentCall>>;
  try {
    resolved = await resolvePaymentCall(
      database,
      providers,
      operationId,
      {
        correlationId: getContext()?.correlation_id ?? operationId,
        cancellation: NEVER_CANCELLED,
      },
      scope,
    );
  } catch (error) {
    if (!isProviderFailure(error)) throw error;
    reportUnsettledRead(runtime, error.code);
    return recorded;
  }
  if (resolved.kind !== 'RESOLVED' && resolved.kind !== 'NOT_OPEN') return recorded;
  const saved = await database.transaction(
    (tx) => readUncomparedAnswer(tx, operationId),
    AFTER_OUTSIDE,
  );
  return Object.freeze({
    kind: 'RESULT',
    result: resolved.result,
    replayed: true,
    conflict: saved?.conflict === true,
  });
}

/** The outcome applied in a transaction of its own; a write conflict re-runs the rule once. */
async function applySettled(
  runtime: PayoutRuntime,
  operationId: string,
  settled: CallOutcome,
  actor: CommerceEventActor,
  recordOnly: boolean,
): Promise<AdvanceOutcome> {
  const database = requireDatabase(runtime);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      return await database.transaction(
        (tx) => applyPayoutOutcome(runtime, tx, operationId, settled, actor, recordOnly),
        AFTER_OUTSIDE,
      );
    } catch (error) {
      if (!isWriteConflict(error)) throw error;
    }
  }
  return database.transaction(async (tx) => {
    const intent = await runtime.releaseIntents.lockReleaseIntent(tx, operationId);
    if (intent === undefined) throw new Error('payout advance: the intent vanished');
    if (intent.resolution !== null) {
      return Object.freeze({ kind: 'RESOLVED' as const, resolution: intent.resolution });
    }
    const payout = await runtime.payoutRecords.loadPayout(tx, intent.payoutId);
    if (payout === undefined) throw new Error('payout advance: the intent names no payout');
    return openItem(runtime, tx, intent, payout, 'APPLY_CONFLICT', { resolve: false, actor });
  }, AFTER_OUTSIDE);
}
