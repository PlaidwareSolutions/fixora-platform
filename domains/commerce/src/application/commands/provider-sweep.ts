import { NEVER_CANCELLED, PROVIDER_REJECTED, isProviderFailure } from '@fixora/platform-adapters';
import { type Transaction, isInsideTransaction } from '@fixora/platform-database';
import { isAppError } from '@fixora/platform-errors';
import { getContext, runWithContext } from '@fixora/platform-observability';
import {
  type PaymentFactSubject,
  type PaymentProviderFact,
  type RegisteredPaymentProviders,
  isPaymentCallInLease,
  readPaymentCall,
  resolvePaymentCall,
  restoreRecordedWebhookFact,
  settleFromRecordedEvent,
} from '@fixora/platform-payments';

import type {
  FactAwaitingReason,
  FactSettlement,
  FactSweepOutcome,
  ProviderEventFactSweep,
  ReadAttemptOutcome,
  SweepFact,
} from '../../domain/aggregates/model.js';
import type { FactSource } from '../../domain/state-machines/common.js';
import {
  type AdvanceRun,
  advancePaymentIntent,
  isWriteConflict,
  statusReadScopeOf,
} from './advance.js';
import { RECONCILE_PROVIDER_FACTS_ACTOR } from './actors.js';
import { isStepRecorded } from './provider-record.js';
import { applyDisputeFact, handDisputeToPerson, lockDisputedPayment } from './dispute-facts.js';
import type { PayoutRuntime } from './payout-commands.js';
import { openItemForRelease } from './payout-advance.js';
import { requestsOfPayout } from './payout-claims.js';
import {
  applyPayoutFact,
  isPayoutFactSubject,
  lockPayoutRelease,
  lockRequestsOfReport,
} from './payout-facts.js';
import {
  type Settled,
  contradictsRecordedAnswer,
  onAppliedIntent,
  onIntentWithPerson,
  onOpenIntent,
  isSaidOfKnownGone,
  isSaidOfTakenOut,
  tellOfKnownPayment,
} from './provider-webhook.js';
import { type CommerceRuntime, requireDatabase } from './runtime.js';
import { tellPersonOfUnmatched } from './unmatched-items.js';

/**
 * `ReconcilePayments`, the provider-calling half (`ReconcileProviderFacts`; FIX-COM-004 Part 3, plan
 * P3-D1 to P3-D12; ADR-0019 PC-5, PC-5a option B, PC-7 as amended 2026-12-01, PC-9, PC-11). It runs
 * on the `payments` queue (`fixora-worker`), outside any transaction, under the system actor
 * `commerce.reconcile-provider-facts`. Two passes per run, each oldest first and bounded:
 *
 * **A. The kept facts** (Part 2's recorder keeps one per verified webhook). Each is rebuilt by the
 * payments package (`restoreRecordedWebhookFact`: only with the platform receipt, the match run
 * again, origin the webhook) and then:
 *
 * - joined to Fixora's call and confirmed or declined: the settlement of a lost answer is run again
 *   (`settleFromRecordedEvent`, in the payments package's own transaction, never in Commerce's: T1),
 *   before Commerce records anything, so a crash between them repeats an idempotent settlement;
 * - the recorder already acted on it: nothing more (`SETTLEMENT_CHECKED`);
 * - held at receipt and joined now: exactly what the recorder does with a joined fact (the open, the
 *   applied and the with-a-person intent), source the recorded event;
 * - kept for an intent already with a person: that person's item holds it, or (once resolved) an
 *   item of its own;
 * - a payout fact held at receipt and joined now to its release (FIX-COM-002 Part 7, G-COM-002-8):
 *   exactly what the recorder does with a joined payout fact (`applyPayoutFact`), with the payout
 *   runtime composed; without it the fact goes to a person (`NO_INTENT`);
 * - still held within the margin: nothing written, the next run tries again;
 * - a dispute reported before its capture was recorded (G-COM-005-2): applied to its payment as a
 *   live report is, on the first run after a capture holds its charge. Until then it is not listed,
 *   and once past the margin each run counts it as awaiting a person (`fact_awaiting_capture`,
 *   after a day `fact_awaiting_unmatched_dispute`, when one item tells a person; the report stays
 *   unconcluded and names no item, so closing that item never frees a payout, G-COM-004-9 D-4). A
 *   failure is tried again on later runs; after five, or without a receipt, the payment gets an item;
 * - otherwise (a dispute that names no charge, a call Commerce never asked, held past the margin, no receipt): recorded
 *   `AWAITING_PERSON` with its reason, and one item that names no payment tells a person
 *   (`unmatched-items.ts`, G-COM-004-9).
 *
 * **B. Unknown calls** (only with a provider composed; none is, OD-W6-17): an intent already with a
 * person whose call is unknown or lapsed is read with `resolvePaymentCall`, outside any transaction.
 * Each read is claimed and committed before it is made (review M-1). A call not recorded, settled
 * or within its lease is never sent and never read. A call settled by the read (or settled before
 * it) goes through the record-only advance: a read-settled fact always needs a person (PC-5a B), so
 * the intent's existing item stays open for that person's `CONFIRM` and nothing moves; a call's own
 * late answer, which needs no person, is applied as its advance would apply it.
 *
 * Every write is under the fact's or the intent's row lock and written once, so two runs at once
 * (two worker replicas) do the work once. Nothing is retried blindly and nothing is corrected
 * automatically (OD-W6-25 A).
 */

/** Engineering constants (P3-D9; OD-W6-25 A: the cadence is configuration in the plan). */
export const RECONCILE_PROVIDER_FACTS_SETTINGS = Object.freeze({
  /** From one slot to the next (the trigger adds one `payments` queue job per slot). */
  intervalMs: 5 * 60 * 1000,
  /** One run's bound; checked between facts and between intents. */
  runBoundMs: 2 * 60 * 1000,
  /**
   * How long a held fact may stay unjoined before it is handed to a person, and how old a kept
   * fact must be before its settlement is checked: five times the 120-second call lease, so a call
   * in flight at the webhook has lapsed or answered (`NOT_OPEN` is then final).
   */
  marginMs: 10 * 60 * 1000,
  /** Facts per run. */
  factBatch: 100,
  /** Intents per run. */
  intentBatch: 100,
  /** Automated bound reads of one unknown call, at most (G-COM-004-10). */
  readAttempts: 3,
  /** Between two automated reads of the same call. */
  readSpacingMs: 60 * 60 * 1000,
  /** G-COM-005-2: failed attempts to apply one kept dispute before a person gets it. */
  disputeAttempts: 5,
  /**
   * Between two counted failures of one kept dispute, so an outage of a few minutes, or two runs at
   * once, cannot use them up. It is still tried on every run.
   */
  disputeAttemptSpacingMs: 30 * 60 * 1000,
  /** G-COM-005-2: after this a dispute whose charge no capture holds is listed for a person. */
  unmatchedDisputeMs: 24 * 60 * 60 * 1000,
});

const RUN: AdvanceRun = Object.freeze({ actor: RECONCILE_PROVIDER_FACTS_ACTOR });

export interface ProviderSweepRun {
  /** The instant the margins are measured from (the job's clock). */
  readonly now?: Date;
  /** Stops between facts and between intents (the runner's signal and bound). */
  readonly shouldStop?: () => boolean;
  readonly marginMs?: number;
  readonly factBatch?: number;
  readonly intentBatch?: number;
}

export interface ProviderSweepSummary {
  readonly facts: number;
  readonly intents: number;
  /** Counts by `<pass>_<outcome>`; never an id. */
  readonly outcomes: Readonly<Record<string, number>>;
  /** False when no provider is composed: pass B did not run. */
  readonly providerComposed: boolean;
  readonly interrupted: boolean;
}

/** One run of both passes. Never rejects for one fact or intent; the summary holds counts only. */
export async function reconcileProviderFactsSweep(
  runtime: CommerceRuntime,
  run: ProviderSweepRun = {},
  payouts?: PayoutRuntime,
): Promise<ProviderSweepSummary> {
  if (getContext() !== undefined) return sweep(runtime, run, payouts);
  return runWithContext({ correlation_id: runtime.newId() }, () => sweep(runtime, run, payouts));
}

/** T1 (ADR-0011; ADR-0019 PC-4): a provider read or a call-record write never runs in a transaction. */
function outsideAnyTransaction(where: string): void {
  if (isInsideTransaction()) {
    throw new TypeError(`${where}: runs outside any transaction (ADR-0011 T1, ADR-0019 PC-4)`);
  }
}

async function sweep(
  runtime: CommerceRuntime,
  run: ProviderSweepRun,
  payouts: PayoutRuntime | undefined,
): Promise<ProviderSweepSummary> {
  outsideAnyTransaction('reconcileProviderFactsSweep');
  const database = requireDatabase(runtime);
  const now = run.now ?? runtime.clock();
  const margin = run.marginMs ?? RECONCILE_PROVIDER_FACTS_SETTINGS.marginMs;
  const outcomes: Record<string, number> = {};
  const count = (key: string): void => {
    outcomes[key] = (outcomes[key] ?? 0) + 1;
  };
  const codes = new Set<string>();
  let interrupted = false;
  let facts = 0;
  let intents = 0;
  if (run.shouldStop?.() === true) {
    // review m-5: a run asked to stop before it began (the worker closing) does nothing
    return Object.freeze({
      facts,
      intents,
      outcomes: Object.freeze(outcomes),
      providerComposed: runtime.providers !== undefined,
      interrupted: true,
    });
  }

  const candidates = await database.transaction((tx) =>
    runtime.providerEvents.listSweepFacts(tx, {
      recordedBefore: new Date(now.getTime() - margin),
      limit: run.factBatch ?? RECONCILE_PROVIDER_FACTS_SETTINGS.factBatch,
    }),
  );
  for (const candidate of candidates) {
    if (run.shouldStop?.() === true) {
      interrupted = true;
      break;
    }
    facts += 1;
    try {
      let result: string;
      try {
        result = await sweepFact(runtime, payouts, candidate.event.id, now, margin);
      } catch (error) {
        if (!isWriteConflict(error)) throw error;
        // review m-6, as the advance does (Part 1): another writer moved the payment meanwhile, so
        // the fact is read and decided once more; a second conflict is a failure handed to a person
        count('fact_conflict_retried');
        result = await sweepFact(runtime, payouts, candidate.event.id, now, margin);
      }
      count(`fact_${result}`);
    } catch (error) {
      const code = isAppError(error) ? error.code : 'INTERNAL';
      codes.add(code);
      count('fact_failed');
      // engineering limit, one failed attempt (the Part 1 review MAJOR-2 precedent): the fact is
      // handed to a person so it cannot head every oldest-first batch. A dispute that names its
      // charge blocks the payout, so it is tried on later runs first (G-COM-005-2)
      try {
        count(
          `fact_${
            isKeptDispute(candidate)
              ? await disputeFailed(runtime, candidate.event.id, code, now)
              : await handToPerson(runtime, candidate.event.id, 'SWEEP_FAILED', now)
          }`,
        );
      } catch {
        count('fact_handoff_failed');
      }
    }
  }

  if (!interrupted) {
    const olderThan = (ms: number) =>
      database.transaction((tx) =>
        runtime.providerEvents.countUnjoinedDisputes(tx, {
          recordedBefore: new Date(now.getTime() - ms),
        }),
      );
    const unjoined = await olderThan(margin);
    const unmatched = await olderThan(
      Math.max(margin, RECONCILE_PROVIDER_FACTS_SETTINGS.unmatchedDisputeMs),
    );
    if (unjoined > unmatched) outcomes.fact_awaiting_capture = unjoined - unmatched;
    if (unmatched > 0) outcomes.fact_awaiting_unmatched_dispute = unmatched;
    interrupted = await tellOfUnmatchedDisputes(runtime, run, now, margin, count, codes);
  }

  const providers = runtime.providers;
  if (providers !== undefined && !interrupted) {
    const due = await database.transaction((tx) =>
      runtime.intents.listReadCandidates(tx, {
        askedBefore: new Date(now.getTime() - margin),
        lastBefore: new Date(now.getTime() - RECONCILE_PROVIDER_FACTS_SETTINGS.readSpacingMs),
        maxAttempts: RECONCILE_PROVIDER_FACTS_SETTINGS.readAttempts,
        limit: run.intentBatch ?? RECONCILE_PROVIDER_FACTS_SETTINGS.intentBatch,
      }),
    );
    for (const intent of due) {
      if (run.shouldStop?.() === true) {
        interrupted = true;
        break;
      }
      intents += 1;
      try {
        count(
          `read_${(await readUnknownCall(runtime, providers, intent.operationId, now)).toLowerCase()}`,
        );
      } catch (error) {
        codes.add(isAppError(error) ? error.code : 'INTERNAL');
        count('read_failed');
      }
    }
  }

  const awaiting = Object.entries(outcomes)
    .filter(([key]) => key.startsWith('fact_awaiting_'))
    .reduce((sum, [, n]) => sum + n, 0);
  if (codes.size > 0 || awaiting > 0) {
    try {
      // D-15, P3-D12: counts and stable codes only, never an id
      runtime.logger.warn('commerce reconcile-provider-facts: facts or calls await a person', {
        operation: 'ReconcileProviderFacts',
        awaiting_person: awaiting,
        failed: (outcomes.fact_failed ?? 0) + (outcomes.read_failed ?? 0),
        error_codes: [...codes].sort().join(','),
      });
    } catch {
      // telemetry never fails the work it observes
    }
  }
  return Object.freeze({
    facts,
    intents,
    outcomes: Object.freeze(outcomes),
    providerComposed: providers !== undefined,
    interrupted,
  });
}

// pass A: the kept facts ------------------------------------------------------------------------

/** Subjects a webhook can join to Fixora's call by an echoed operation id only (PC-7). */
const JOINED_BY_ECHO_ONLY: ReadonlySet<PaymentFactSubject> = new Set([
  'CAPTURE',
  'AUTHORIZATION_ADJUSTMENT',
  'AUTHORIZATION_RELEASE',
]);

/**
 * The operation id the webhook carried (P3-D3): for a held fact the one kept with it; for a fact
 * joined at receipt, its ask's operation id when the provider echoed it. A row written before the
 * column was added (none in any environment) is read as echoed only where nothing else could have
 * joined it: a capture, a raise or a release, or a fact with no reference.
 */
function echoedOperationIdOf(kept: SweepFact): string | null {
  const ask = kept.fact.ask;
  if (ask.kind === 'HELD') return kept.fact.echoedOperationId;
  if (ask.kind !== 'RECORDED') return null;
  const echoed =
    ask.echoed ??
    (JOINED_BY_ECHO_ONLY.has(kept.fact.subject as PaymentFactSubject) ||
      kept.event.providerObjectReference === null);
  return echoed ? ask.operationId : null;
}

/** The one call site of the restore (ADR-0019 PC-7 amendment, condition 4; a source scan holds it). */
function restoreKept(tx: Transaction, kept: SweepFact): Promise<PaymentProviderFact | null> {
  return restoreRecordedWebhookFact(tx, {
    provider: kept.event.provider,
    eventId: kept.event.providerEventId,
    subject: kept.fact.subject as PaymentFactSubject,
    outcome: kept.fact.outcome,
    providerReference: kept.event.providerObjectReference,
    amount: kept.fact.amount,
    occurredAt: kept.event.occurredAt,
    echoedOperationId: echoedOperationIdOf(kept),
    namedRequest: kept.fact.namedRequest,
    dispute: kept.fact.dispute,
  });
}

const settles = (fact: PaymentProviderFact | null): fact is PaymentProviderFact =>
  fact?.ask.kind === 'RECORDED' && (fact.outcome === 'CONFIRMED' || fact.outcome === 'DECLINED');

const operationOf = (fact: PaymentProviderFact | null): string | null =>
  fact?.ask.kind === 'RECORDED' ? fact.ask.operationId : null;

/** One kept fact: restore, settle again outside any transaction, then decide under its lock. */
async function sweepFact(
  runtime: CommerceRuntime,
  payouts: PayoutRuntime | undefined,
  providerEventId: string,
  now: Date,
  margin: number,
): Promise<string> {
  const database = requireDatabase(runtime);
  const first = await database.transaction(async (tx) => {
    const kept = await runtime.providerEvents.loadSweepFact(tx, providerEventId);
    if (kept === undefined || kept.swept) return undefined;
    return restoreKept(tx, kept);
  });
  if (first === undefined) return 'already_swept';
  let settlement: FactSettlement | null = null;
  if (settles(first)) {
    // ADR-0019 PC-7 "its sweep runs the same settlement again from that recorded fact"
    outsideAnyTransaction('settleFromRecordedEvent');
    settlement = await settleFromRecordedEvent(database, first);
  }
  return database.transaction((tx) =>
    decide(runtime, payouts, tx, {
      providerEventId,
      settlement,
      settledFor: settlement === null ? null : operationOf(first),
      now,
      margin,
    }),
  );
}

interface Decision {
  readonly providerEventId: string;
  readonly settlement: FactSettlement | null;
  /** The operation the settlement was run for, to tell a fact that joined only after it. */
  readonly settledFor: string | null;
  readonly now: Date;
  readonly margin: number;
}

const OUTCOME_OF: Readonly<Record<Settled['disposition'], FactSweepOutcome>> = Object.freeze({
  APPLIED: 'APPLIED',
  ALREADY_APPLIED: 'ALREADY_APPLIED',
  RECONCILIATION: 'RECONCILIATION',
  KEPT: 'KEPT_WITH_ITEM',
  HELD: 'AWAITING_PERSON',
});

async function decide(
  runtime: CommerceRuntime,
  payouts: PayoutRuntime | undefined,
  tx: Transaction,
  decision: Decision,
): Promise<string> {
  const kept = await runtime.providerEvents.loadSweepFact(tx, decision.providerEventId, {
    lock: true,
  });
  if (kept === undefined || kept.swept) return 'already_swept';
  // restored again under the lock: the settlement above may have changed the call record
  const fact = await restoreKept(tx, kept);
  const write = async (
    outcome: FactSweepOutcome,
    extra: { readonly reason?: FactAwaitingReason; readonly itemId?: string | null } = {},
  ): Promise<string> => {
    const record: ProviderEventFactSweep = {
      providerEventId: kept.event.id,
      restored:
        fact === null
          ? null
          : {
              askKind: fact.ask.kind,
              operationId: operationOf(fact),
              needsConfirmation: fact.needsConfirmation,
            },
      settlement: fact?.ask.kind === 'RECORDED' ? decision.settlement : null,
      outcome,
      reason: extra.reason ?? null,
      reconciliationItemId: extra.itemId ?? null,
      sweptAt: runtime.clock(),
    };
    await runtime.providerEvents.recordFactSweep(tx, record);
    return outcome === 'AWAITING_PERSON'
      ? `awaiting_${(extra.reason ?? 'UNKNOWN').toLowerCase()}`
      : outcome.toLowerCase();
  };
  /** Only a person can act: the payment's item, or one that names no payment (G-COM-004-9). */
  const awaiting = async (reason: FactAwaitingReason, itemId: string | null = null) =>
    write('AWAITING_PERSON', {
      reason,
      itemId: itemId ?? (await itemOfUnmatched(runtime, tx, kept)),
    });
  if (fact === null) {
    // G-COM-005-2: without its receipt a dispute is never applied; the payment it names gets an item
    const itemId = await itemOfDispute(runtime, tx, kept);
    return awaiting('NO_RECEIPT', itemId);
  }
  if (settles(fact) && decision.settledFor !== operationOf(fact)) {
    // joined only after the settlement step looked at it: the next run settles it first
    return 'joined_late';
  }
  const disposition = kept.fact.disposition;
  if (disposition !== 'HELD' && disposition !== 'KEPT') {
    // the recorder already applied it or handed it to a person; only the settlement was owed
    return write('SETTLEMENT_CHECKED');
  }
  const ask = fact.ask;
  const source: FactSource = {
    kind: 'PROVIDER_EVENT',
    providerEventId: kept.event.id,
    eventId: kept.event.providerEventId,
  };
  if (ask.kind === 'NONE') {
    const paymentId = await lockDisputedPayment(runtime, tx, kept.event.provider, fact);
    if (paymentId === undefined) return awaiting('DISPUTE');
    // G-COM-005-2: reported before its capture was recorded, and applied now as a live report is
    const joined = await applyDisputeFact(runtime, tx, paymentId, fact, {
      source,
      providerEventId: kept.event.id,
      receivedAt: kept.event.createdAt,
      actor: RUN.actor,
    });
    // a report that closes nothing about a dispute already recorded: the payment shows it, no item
    return joined.disposition === 'KEPT'
      ? write('ALREADY_APPLIED')
      : write(OUTCOME_OF[joined.disposition], { itemId: joined.itemId });
  }
  if (ask.kind === 'HELD') {
    if (kept.fact.recordedAt.getTime() >= decision.now.getTime() - decision.margin) {
      return 'still_held'; // PC-7: normally joined within one run; nothing written yet
    }
    const itemId =
      (await itemOfKnownPayout(runtime, payouts, tx, kept, fact)) ??
      // told when it was received, or now that the hold is known
      kept.fact.reconciliationItemId ??
      (await tellOfKnownPayment(runtime, tx, fact, kept.event, RUN));
    if (itemId !== undefined) return write('RECONCILIATION', { itemId });
    if (await isSaidOfTakenOut(runtime, tx, fact, kept.event)) return write('ALREADY_APPLIED');
    if (await isSaidOfKnownGone(runtime, tx, fact, kept.event)) return write('ALREADY_APPLIED');
    return awaiting('STILL_HELD');
  }
  const intent = await runtime.intents.lockIntent(tx, ask.operationId);
  if (intent === undefined) {
    // FIX-COM-002 Part 7: a payout fact joins the release's recorded call, not a payment intent
    if (payouts !== undefined) {
      const { event, fact: stored } = kept;
      await lockRequestsOfReport(payouts, tx, event.provider, fact, stored.namedRequest);
    }
    const release =
      payouts !== undefined && isPayoutFactSubject(fact.subject)
        ? await lockPayoutRelease(payouts, tx, ask.operationId)
        : undefined;
    if (release === undefined || payouts === undefined) {
      // an item that names the payment says it already
      return awaiting('NO_INTENT', kept.fact.reconciliationItemId);
    }
    const applied = await applyPayoutFact(payouts, tx, release, fact, {
      source,
      providerEventId: kept.event.id,
      actor: RUN.actor,
      contradicts: () => contradictsRecordedAnswer(tx, fact),
    });
    return write(OUTCOME_OF[applied.disposition], { itemId: applied.itemId });
  }
  let settled: Settled;
  if (await isStepRecorded(runtime, tx, intent)) {
    settled = await onAppliedIntent(
      runtime,
      tx,
      intent,
      fact,
      source,
      kept.event.id,
      RUN,
      kept.fact.storedOrder,
    );
  } else if (intent.resolution === 'RECONCILIATION') {
    settled = await onIntentWithPerson(runtime, tx, intent, fact, kept.event.id, RUN);
  } else {
    settled = await onOpenIntent(runtime, tx, intent, fact, source, kept.event.id, RUN);
  }
  return write(OUTCOME_OF[settled.disposition], { itemId: settled.itemId });
}

/**
 * G-COM-002-20: a payout report that names no request, about a provider payout that a request's own
 * answer or another report named, or whose own data names one. It moves nothing (PC-7); a person gets one conflict item that names
 * the payout, instead of one that names nothing. `undefined`: no request is known for it. When
 * more than one is (G-COM-005-55), each of them gets such an item, in the same transaction; the first is answered.
 */
async function itemOfKnownPayout(
  runtime: CommerceRuntime,
  payouts: PayoutRuntime | undefined,
  tx: Transaction,
  kept: SweepFact,
  fact: PaymentProviderFact,
): Promise<string | undefined> {
  const { provider, providerObjectReference: providerReference } = kept.event;
  if (payouts === undefined || providerReference === null || !isPayoutFactSubject(fact.subject)) {
    return undefined;
  }
  await lockRequestsOfReport(payouts, tx, provider, fact, kept.fact.namedRequest);
  const { requests } = await requestsOfPayout(payouts, tx, { provider, providerReference });
  let first: string | undefined;
  for (const { operationId } of requests) {
    const release = await lockPayoutRelease(payouts, tx, operationId);
    if (release === undefined) continue;
    const kind = 'PROVIDER_ANSWER_CONFLICT';
    const { reconciliation } = runtime;
    const open = await reconciliation.findOpenItemOfOperation(tx, operationId, kind);
    const itemId =
      open !== undefined && (await reconciliation.reportJoinedItem(tx, open, kept.event.id))
        ? open
        : await openItemForRelease(payouts, tx, release, kind, {
            actor: RUN.actor,
            fact,
            providerEventId: kept.event.id,
          });
    first ??= itemId;
  }
  return first;
}

/** G-COM-005-2: a dispute kept with no payment that names the charge it disputes. */
const isKeptDispute = (kept: SweepFact): boolean =>
  kept.fact.disposition === 'KEPT' && (kept.fact.dispute?.disputedReference ?? null) !== null;

/**
 * G-COM-004-9: the item of a report the sweep concludes with no payment. `null` when the recorder knew
 * the payment: that report was applied, or its item holds it, and only its settlement was owed. `null`
 * too for a dispute that names its charge (plan D-4): a report whose own record names a closed item
 * counts as dealt with, and a capture recorded later would then be paid out.
 */
async function itemOfUnmatched(
  runtime: CommerceRuntime,
  tx: Transaction,
  kept: SweepFact,
): Promise<string | null> {
  // an item the recorder opened always comes with the payment, so the payment alone decides
  if (kept.event.paymentId !== null) return null;
  const told = await tellPersonOfUnmatched(runtime, tx, kept, RUN.actor);
  return isKeptDispute(kept) ? null : told.itemId;
}

/**
 * G-COM-004-9 (plan section 2, row 6): a dispute whose charge no capture holds after a day gets one
 * item. The report itself stays as it is, unconcluded and naming no item. Answers whether the run was
 * asked to stop.
 */
async function tellOfUnmatchedDisputes(
  runtime: CommerceRuntime,
  run: ProviderSweepRun,
  now: Date,
  margin: number,
  count: (key: string) => void,
  codes: Set<string>,
): Promise<boolean> {
  const database = requireDatabase(runtime);
  const untold = await database.transaction((tx) =>
    runtime.providerEvents.listUntoldDisputes(tx, {
      recordedBefore: new Date(
        now.getTime() - Math.max(margin, RECONCILE_PROVIDER_FACTS_SETTINGS.unmatchedDisputeMs),
      ),
      limit: run.factBatch ?? RECONCILE_PROVIDER_FACTS_SETTINGS.factBatch,
    }),
  );
  for (const id of untold) {
    if (run.shouldStop?.() === true) return true;
    try {
      const opened = await database.transaction(async (tx) => {
        const kept = await runtime.providerEvents.loadSweepFact(tx, id, { lock: true });
        if (kept === undefined || kept.swept) return false;
        return (await tellPersonOfUnmatched(runtime, tx, kept, RUN.actor)).opened;
      });
      if (opened) count('unmatched_dispute_item_opened');
    } catch (error) {
      // nothing was written; the next run tries again. Nobody was told (G-COM-002-31)
      codes.add(isAppError(error) ? error.code : 'INTERNAL');
      count('fact_failed');
      count('fact_handoff_failed');
    }
  }
  return false;
}

/** The item of a dispute that cannot be applied, on the payment it names; `null` for another fact. */
async function itemOfDispute(
  runtime: CommerceRuntime,
  tx: Transaction,
  kept: SweepFact,
): Promise<string | null> {
  const disputed = kept.fact.dispute?.disputedReference ?? null;
  if (!isKeptDispute(kept) || disputed === null) return null;
  const paymentId = await runtime.payments.lockPaymentOfCapture(tx, kept.event.provider, disputed);
  if (paymentId === undefined) return null;
  return handDisputeToPerson(runtime, tx, paymentId, {
    providerEventId: kept.event.id,
    actor: RUN.actor,
  });
}

/**
 * G-COM-005-2: a failed attempt on a kept dispute is recorded, and the next run tries again. Failures
 * within `disputeAttemptSpacingMs` of the last recorded one are not counted. At the
 * limit the dispute is handed to a person as an item of its payment. When this fails too (the
 * database is away) nothing is written, and the next run tries again.
 */
async function disputeFailed(
  runtime: CommerceRuntime,
  providerEventId: string,
  errorCode: string,
  now: Date,
): Promise<string> {
  return requireDatabase(runtime).transaction(async (tx) => {
    const kept = await runtime.providerEvents.loadSweepFact(tx, providerEventId, { lock: true });
    if (kept === undefined || kept.swept) return 'already_swept';
    const attempts = await runtime.providerEvents.recordSweepFailure(tx, {
      providerEventId,
      errorCode,
      failedAt: now,
      spacingMs: RECONCILE_PROVIDER_FACTS_SETTINGS.disputeAttemptSpacingMs,
    });
    if (attempts < RECONCILE_PROVIDER_FACTS_SETTINGS.disputeAttempts)
      return 'dispute_retried_later';
    await runtime.providerEvents.recordFactSweep(tx, {
      providerEventId,
      restored: null,
      settlement: null,
      outcome: 'AWAITING_PERSON',
      reason: 'SWEEP_FAILED',
      reconciliationItemId: await itemOfDispute(runtime, tx, kept),
      sweptAt: now,
    });
    return 'awaiting_sweep_failed';
  });
}

/** A fact the sweep could not conclude, handed to a person once (P3-D12). */
async function handToPerson(
  runtime: CommerceRuntime,
  providerEventId: string,
  reason: FactAwaitingReason,
  now: Date,
): Promise<string> {
  return requireDatabase(runtime).transaction(async (tx) => {
    const kept = await runtime.providerEvents.loadSweepFact(tx, providerEventId, { lock: true });
    if (kept === undefined || kept.swept) return 'already_swept';
    await runtime.providerEvents.recordFactSweep(tx, {
      providerEventId,
      restored: null,
      settlement: null,
      outcome: 'AWAITING_PERSON',
      reason,
      reconciliationItemId: await itemOfUnmatched(runtime, tx, kept),
      sweptAt: now,
    });
    return `awaiting_${reason.toLowerCase()}`;
  });
}

// pass B: unknown calls -------------------------------------------------------------------------

/**
 * One unknown call (review M-1): under the intent's lock the attempt is claimed (`STARTED`, the limit
 * and the spacing checked in the same statement) and committed BEFORE the provider is read, so two
 * runs at once read once and a crash after the read still counts it; the read runs outside any
 * transaction; what it found is appended (`FINISHED`). A call never recorded or already settled is
 * concluded without a read. Settled (by this read, or before it: a crash after an earlier read, or
 * the call's own late answer), the call is applied through the record-only advance: a read-settled
 * fact needs a person (PC-5a B), so the intent's item stays open for that person's `CONFIRM` and
 * nothing moves; the call's own answer, which needs no person, is applied as its advance would.
 */
async function readUnknownCall(
  runtime: CommerceRuntime,
  providers: RegisteredPaymentProviders,
  operationId: string,
  now: Date,
): Promise<ReadAttemptOutcome | 'READ_REFUSED' | 'IN_LEASE' | 'NOT_DUE' | 'GONE'> {
  const database = requireDatabase(runtime);
  const claimed = await database.transaction(async (tx) => {
    const intent = await runtime.intents.lockIntent(tx, operationId);
    if (intent?.resolution !== null) return { kind: 'GONE' } as const;
    if (await isPaymentCallInLease(tx, operationId)) return { kind: 'IN_LEASE' } as const;
    const claim = await runtime.intents.claimReadAttempt(tx, {
      operationId,
      maxAttempts: RECONCILE_PROVIDER_FACTS_SETTINGS.readAttempts,
      lastBefore: new Date(now.getTime() - RECONCILE_PROVIDER_FACTS_SETTINGS.readSpacingMs),
      attemptedAt: now,
    });
    if (claim === undefined) return { kind: 'NOT_DUE' } as const;
    const recorded = await readPaymentCall(tx, operationId);
    if (recorded?.status !== 'UNKNOWN') {
      // never sent (a person's READ sends it), or settled already: no read
      const outcome: ReadAttemptOutcome = recorded === undefined ? 'NOT_RECORDED' : 'NOT_OPEN';
      await runtime.intents.recordReadOutcome(tx, {
        operationId,
        attempt: claim.attempt,
        outcome,
        recordedAt: runtime.clock(),
      });
      return { kind: 'CONCLUDED', outcome } as const;
    }
    return { kind: 'CLAIMED', attempt: claim.attempt } as const;
  });
  if (claimed.kind === 'GONE' || claimed.kind === 'IN_LEASE' || claimed.kind === 'NOT_DUE') {
    return claimed.kind;
  }
  let outcome: ReadAttemptOutcome;
  let refused = false;
  if (claimed.kind === 'CONCLUDED') {
    outcome = claimed.outcome;
  } else {
    // FIX-COM-006 P2-D3: the recorded scope of the read, in a transaction of its own, committed
    // before the provider is read
    const scope = await database.transaction((tx) => statusReadScopeOf(runtime, tx, operationId));
    outsideAnyTransaction('resolvePaymentCall');
    try {
      const resolved = await resolvePaymentCall(
        database,
        providers,
        operationId,
        {
          correlationId: getContext()?.correlation_id ?? operationId,
          cancellation: NEVER_CANCELLED,
        },
        scope,
      );
      outcome =
        resolved.kind === 'RESOLVED'
          ? 'RESOLVED'
          : resolved.kind === 'NOT_OPEN'
            ? 'NOT_OPEN'
            : resolved.kind === 'NOT_RESOLVABLE'
              ? 'NOT_RESOLVABLE'
              : 'UNRESOLVED';
    } catch (error) {
      // a read the provider could not answer settles nothing (ADR-0019 PC-5); a defect throws, and
      // its claim still counts toward the limit
      if (!isProviderFailure(error)) throw error;
      outcome = 'READ_FAILED';
      // G-COM-002-31: recorded as a failed read all the same; the run counts it apart from silence
      refused = error.code === PROVIDER_REJECTED.code;
    }
    const attempt = claimed.attempt;
    const found = outcome;
    await database.transaction((tx) =>
      runtime.intents.recordReadOutcome(tx, {
        operationId,
        attempt,
        outcome: found,
        recordedAt: runtime.clock(),
      }),
    );
  }
  if (outcome === 'RESOLVED' || outcome === 'NOT_OPEN') {
    await advancePaymentIntent(runtime, operationId, { recordOnly: true, actor: RUN.actor });
  }
  return refused ? 'READ_REFUSED' : outcome;
}
