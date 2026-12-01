import { NEVER_CANCELLED, isProviderFailure } from '@fixora/platform-adapters';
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
import { type AdvanceRun, advancePaymentIntent, isWriteConflict } from './advance.js';
import { RECONCILE_PROVIDER_FACTS_ACTOR } from './actors.js';
import {
  type Settled,
  onAppliedIntent,
  onIntentWithPerson,
  onOpenIntent,
} from './provider-webhook.js';
import { type CommerceRuntime, requireDatabase } from './runtime.js';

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
 * - still held within the margin: nothing written, the next run tries again;
 * - otherwise (a dispute, a call Commerce never asked, held past the margin, no receipt): recorded
 *   `AWAITING_PERSON` with its reason; such a fact has no payment, so no item (G-COM-004-9).
 *
 * **B. Unknown calls** (only with a provider composed; none is, OD-W6-17): an intent already with a
 * person whose call is unknown or lapsed is read with `resolvePaymentCall`, outside any transaction.
 * A call not recorded, settled or within its lease is never sent and never read. A read that settles
 * the call is applied through the record-only advance: a read-settled fact always needs a person
 * (PC-5a B), so it becomes a confirmation on the intent's item; nothing moves.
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
): Promise<ProviderSweepSummary> {
  if (getContext() !== undefined) return sweep(runtime, run);
  return runWithContext({ correlation_id: runtime.newId() }, () => sweep(runtime, run));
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
      count(`fact_${await sweepFact(runtime, candidate.event.id, now, margin)}`);
    } catch (error) {
      codes.add(isAppError(error) ? error.code : 'INTERNAL');
      if (isWriteConflict(error)) {
        // another writer moved the payment meanwhile: the next run tries again
        count('fact_conflict');
        continue;
      }
      count('fact_failed');
      // engineering limit, one failed attempt (the Part 1 review MAJOR-2 precedent): the fact is
      // handed to a person so it cannot head every oldest-first batch
      try {
        count(`fact_${await handToPerson(runtime, candidate.event.id, 'SWEEP_FAILED', now)}`);
      } catch {
        count('fact_handoff_failed');
      }
    }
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
          `read_${(await readUnknownCall(runtime, providers, intent.operationId)).toLowerCase()}`,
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
]);

/**
 * The operation id the webhook carried (P3-D3): for a held fact the one kept with it; for a fact
 * joined at receipt, its ask's operation id when the provider echoed it. A row written before the
 * column was added (none in any environment) is read as echoed only where nothing else could have
 * joined it: a capture or a raise, or a fact with no reference.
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
  });
}

const settles = (fact: PaymentProviderFact | null): fact is PaymentProviderFact =>
  fact?.ask.kind === 'RECORDED' && (fact.outcome === 'CONFIRMED' || fact.outcome === 'DECLINED');

const operationOf = (fact: PaymentProviderFact | null): string | null =>
  fact?.ask.kind === 'RECORDED' ? fact.ask.operationId : null;

/** One kept fact: restore, settle again outside any transaction, then decide under its lock. */
async function sweepFact(
  runtime: CommerceRuntime,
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
    decide(runtime, tx, {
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
  if (fact === null) return write('AWAITING_PERSON', { reason: 'NO_RECEIPT' });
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
  if (ask.kind === 'NONE') return write('AWAITING_PERSON', { reason: 'DISPUTE' });
  if (ask.kind === 'HELD') {
    if (kept.fact.recordedAt.getTime() >= decision.now.getTime() - decision.margin) {
      return 'still_held'; // PC-7: normally joined within one run; nothing written yet
    }
    return write('AWAITING_PERSON', { reason: 'STILL_HELD' });
  }
  const intent = await runtime.intents.lockIntent(tx, ask.operationId);
  if (intent === undefined) return write('AWAITING_PERSON', { reason: 'NO_INTENT' });
  const source: FactSource = {
    kind: 'PROVIDER_EVENT',
    providerEventId: kept.event.id,
    eventId: kept.event.providerEventId,
  };
  let settled: Settled;
  if (intent.resolution === 'RECONCILIATION') {
    settled = await onIntentWithPerson(runtime, tx, intent, fact, kept.event.id, RUN);
  } else if (intent.resolution === 'APPLIED') {
    settled = await onAppliedIntent(runtime, tx, intent, fact, source, kept.event.id, RUN);
  } else {
    settled = await onOpenIntent(runtime, tx, intent, fact, source, kept.event.id, RUN);
  }
  return write(OUTCOME_OF[settled.disposition], { itemId: settled.itemId });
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
      reconciliationItemId: null,
      sweptAt: now,
    });
    return `awaiting_${reason.toLowerCase()}`;
  });
}

// pass B: unknown calls -------------------------------------------------------------------------

/** One unknown call: its record read, a bound read outside any transaction, one examination row. */
async function readUnknownCall(
  runtime: CommerceRuntime,
  providers: RegisteredPaymentProviders,
  operationId: string,
): Promise<ReadAttemptOutcome | 'IN_LEASE'> {
  const database = requireDatabase(runtime);
  const seen = await database.transaction(async (tx) => {
    const recorded = await readPaymentCall(tx, operationId);
    if (recorded === undefined) return 'NOT_RECORDED' as const; // never sent: a person's READ sends
    if (await isPaymentCallInLease(tx, operationId)) return 'IN_LEASE' as const;
    return recorded.status === 'UNKNOWN' ? ('OPEN' as const) : ('NOT_OPEN' as const);
  });
  if (seen === 'IN_LEASE') return 'IN_LEASE';
  let outcome: ReadAttemptOutcome = seen === 'OPEN' ? 'UNRESOLVED' : seen;
  if (seen === 'OPEN') {
    outsideAnyTransaction('resolvePaymentCall');
    try {
      const resolved = await resolvePaymentCall(database, providers, operationId, {
        correlationId: getContext()?.correlation_id ?? operationId,
        cancellation: NEVER_CANCELLED,
      });
      outcome =
        resolved.kind === 'RESOLVED'
          ? 'RESOLVED'
          : resolved.kind === 'NOT_OPEN'
            ? 'NOT_OPEN'
            : resolved.kind === 'NOT_RESOLVABLE'
              ? 'NOT_RESOLVABLE'
              : 'UNRESOLVED';
    } catch (error) {
      // a read the provider could not answer settles nothing (ADR-0019 PC-5); a defect throws
      if (!isProviderFailure(error)) throw error;
      outcome = 'READ_FAILED';
    }
  }
  await database.transaction(async (tx) => {
    const intent = await runtime.intents.lockIntent(tx, operationId);
    if (intent === undefined) throw new Error('reconcileProviderFacts: the intent vanished');
    await runtime.intents.recordReadAttempt(tx, {
      operationId,
      outcome,
      attemptedAt: runtime.clock(),
    });
  });
  if (outcome === 'RESOLVED') {
    // the record now holds a read-settled fact, which always needs a person (PC-5a B): the
    // record-only advance opens the confirmation on the intent's item; nothing is applied or sent
    await advancePaymentIntent(runtime, operationId, { recordOnly: true, actor: RUN.actor });
  }
  return outcome;
}
