import { isAppError } from '@fixora/platform-errors';
import { getContext, runWithContext } from '@fixora/platform-observability';
import { readUncomparedAnswer } from '@fixora/platform-payments';

import {
  type AdvanceOutcome,
  advancePaymentIntent,
  openReconciliation,
  openUnlinkedItem,
} from './advance.js';
import type { ProviderCallIntent } from '../../domain/aggregates/model.js';
import { RECONCILE_PAYMENTS_ACTOR } from './actors.js';
import { requestInTheWay } from './earlier-requests.js';
import { type CommerceRuntime, requireDatabase } from './runtime.js';

/**
 * `ReconcilePayments`, part 1 (FIX-COM-004 plan D-7, section 8; G-COM-002-4; ADR-0019 PC-4, PC-5):
 * the sweep of provider-call intents that nothing resolved and nothing handed to a person. Each run
 * lists the unresolved intents with no reconciliation item asked before `now - margin`, oldest
 * first, and advances each **record-only**: no provider is needed, none is called and nothing is
 * read from it, only Fixora's own call record. A call never claimed becomes a `PROVIDER_CALL_NOT_SENT`
 * item (the intent stays open for a person's READ, which may send it); an answered call with no
 * Commerce step is applied through the FIX-COM-003 operation and audited under the job's actor; every
 * other outcome opens the item the advance opens. Nothing is retried automatically.
 *
 * The provider-calling half (a bound status read for an unclear call, re-settling recorded events,
 * re-joining held facts) is Part 2, on the `payments` queue (PC-11).
 */

/** Engineering constants (the `SUPPLY_JOB_SETTINGS` precedent; no founder value). */
export const RECONCILE_PAYMENTS_SETTINGS = Object.freeze({
  /** From the end of one run to the start of the next. */
  intervalMs: 5 * 60 * 1000,
  /** One run's bound; checked between intents. */
  runBoundMs: 2 * 60 * 1000,
  /** Five times the 120-second call lease: an after-commit advance has had its turn. */
  marginMs: 10 * 60 * 1000,
  /** Intents per run. */
  batch: 100,
  /**
   * G-COM-002-14: how far back a run looks for ended requests that still hold back the next one.
   * Each is met on the first run past the margin, so this only has to outlast a stopped worker.
   */
  unansweredWindowMs: 7 * 24 * 60 * 60 * 1000,
});

export type SweepOutcomeKey =
  'applied' | 'already_applied' | 'waiting' | 'resolved' | 'failed' | `item_${string}`;

export interface SweepSummary {
  readonly examined: number;
  readonly outcomes: Readonly<Record<string, number>>;
  /** True when the bound or the signal stopped the run before the batch was done. */
  readonly interrupted: boolean;
}

function keyOf(outcome: AdvanceOutcome): SweepOutcomeKey {
  switch (outcome.kind) {
    case 'APPLIED':
      return 'applied';
    case 'ALREADY_APPLIED':
      return 'already_applied';
    case 'WAITING':
      return 'waiting';
    case 'RESOLVED':
      return 'resolved';
    case 'RECONCILIATION':
      return `item_${outcome.reconciliationKind.toLowerCase()}`;
  }
}

export interface SweepRun {
  /** The instant the margin is measured from (the job's clock). */
  readonly now?: Date;
  /** Stops between intents (the scheduler's signal and bound). */
  readonly shouldStop?: () => boolean;
  readonly marginMs?: number;
  readonly batch?: number;
}

/**
 * One run. Never rejects for one intent: an intent whose advance throws is counted `failed` and is
 * left for the next run (its transaction rolled back). The summary holds counts only.
 */
export async function reconcilePaymentsSweep(
  runtime: CommerceRuntime,
  run: SweepRun = {},
): Promise<SweepSummary> {
  // the items it opens carry a correlation: the scheduler's run, or a fresh one outside any
  if (getContext() !== undefined) return sweep(runtime, run);
  return runWithContext({ correlation_id: runtime.newId() }, () => sweep(runtime, run));
}

async function sweep(runtime: CommerceRuntime, run: SweepRun): Promise<SweepSummary> {
  const database = requireDatabase(runtime);
  const now = run.now ?? runtime.clock();
  const margin = run.marginMs ?? RECONCILE_PAYMENTS_SETTINGS.marginMs;
  const batch = run.batch ?? RECONCILE_PAYMENTS_SETTINGS.batch;
  const candidates = await database.transaction((tx) =>
    runtime.intents.listSweepCandidates(tx, {
      askedBefore: new Date(now.getTime() - margin),
      limit: batch,
    }),
  );
  const outcomes: Record<string, number> = {};
  const count = (key: string): void => {
    outcomes[key] = (outcomes[key] ?? 0) + 1;
  };
  let examined = 0;
  let interrupted = false;
  const codes = new Set<string>();
  for (const intent of candidates) {
    if (run.shouldStop?.() === true) {
      interrupted = true;
      break;
    }
    examined += 1;
    try {
      const outcome = await advancePaymentIntent(runtime, intent.operationId, {
        recordOnly: true,
        actor: RECONCILE_PAYMENTS_ACTOR,
      });
      count(keyOf(outcome));
    } catch (error) {
      count('failed');
      codes.add(isAppError(error) ? error.code : 'INTERNAL');
      // review MAJOR-2 (engineering limit: one failed attempt): the intent is handed to a person, so
      // it leaves the candidate list and cannot head every later batch; if even that write fails,
      // the next run tries again and the summary counts it
      try {
        await handToPerson(runtime, intent.operationId);
        count('item_sweep_advance_failed');
      } catch {
        count('handoff_failed');
      }
    }
  }
  if (!interrupted) {
    try {
      const told = await handOverUnanswered(runtime, now, margin, batch, run);
      if (told.items > 0) outcomes.item_unanswered_request = told.items;
      interrupted = told.interrupted;
    } catch (error) {
      count('failed');
      codes.add(isAppError(error) ? error.code : 'INTERNAL');
    }
  }
  if (codes.size > 0) {
    try {
      // review NOTE (D-15): counts and stable codes only, never an id
      runtime.logger.warn('commerce reconcile-payments: intents were not advanced', {
        operation: 'ReconcilePayments',
        failed: outcomes.failed ?? 0,
        error_codes: [...codes].sort().join(','),
      });
    } catch {
      // telemetry never fails the work it observes
    }
  }
  return Object.freeze({ examined, outcomes: Object.freeze(outcomes), interrupted });
}

/**
 * G-COM-002-14: a hold, raise or refund that ended and is still in the way (its call never answered
 * for itself, or its item was closed too early) holds back
 * every later request of its kind. One item tells a person, unless one about it is open already.
 * Nothing is sent or moved; closing the item is what lets a new request through. A run looks at every
 * such request of the window, a page at a time, so handled ones never crowd out a new one.
 */
async function handOverUnanswered(
  runtime: CommerceRuntime,
  now: Date,
  margin: number,
  page: number,
  run: SweepRun,
): Promise<{ readonly items: number; readonly interrupted: boolean }> {
  const database = requireDatabase(runtime);
  const bounds = {
    from: new Date(now.getTime() - RECONCILE_PAYMENTS_SETTINGS.unansweredWindowMs),
    before: new Date(now.getTime() - margin),
    limit: page,
  };
  let items = 0;
  let after: ProviderCallIntent | undefined;
  do {
    if (run.shouldStop?.() === true) return { items, interrupted: true };
    const read = await database.transaction(async (tx) => {
      const requests = await runtime.intents.listDoubtfulRequests(tx, {
        ...bounds,
        ...(after === undefined ? {} : { after }),
      });
      const undecided: string[] = [];
      for (const request of requests) {
        if ((await requestInTheWay(runtime, tx, request)) === 'EARLIER_REQUEST_UNDECIDED') {
          undecided.push(request.operationId);
        }
      }
      return { last: requests.length === page ? requests.at(-1) : undefined, undecided };
    });
    for (const operationId of read.undecided) {
      if (await tellOnce(runtime, database, operationId)) items += 1;
    }
    after = read.last;
  } while (after !== undefined);
  return { items, interrupted: false };
}

/** Looks again under the request's lock, and opens the item when none is open. */
async function tellOnce(
  runtime: CommerceRuntime,
  database: ReturnType<typeof requireDatabase>,
  operationId: string,
): Promise<boolean> {
  return database.transaction(async (tx) => {
    const intent = await runtime.intents.lockIntent(tx, operationId);
    if (intent === undefined) return false;
    if ((await requestInTheWay(runtime, tx, intent)) !== 'EARLIER_REQUEST_UNDECIDED') return false;
    // G-COM-002-13: its own answer is saved and nobody compared it. `compareSavedAnswersSweep` does
    // that, and opens the item when it is a contradiction; one here would be a second for one cause
    if ((await readUncomparedAnswer(tx, operationId)) !== undefined) return false;
    const about = await runtime.reconciliation.listItemsOfOperation(tx, operationId);
    if (about.some((item) => item.status === 'OPEN')) return false;
    await openUnlinkedItem(runtime, tx, intent, 'PROVIDER_OUTCOME_UNKNOWN', {
      actor: RECONCILE_PAYMENTS_ACTOR,
    });
    return true;
  });
}

/** A `SWEEP_ADVANCE_FAILED` item for an intent the sweep could not advance (review MAJOR-2). */
async function handToPerson(runtime: CommerceRuntime, operationId: string): Promise<void> {
  await requireDatabase(runtime).transaction(async (tx) => {
    const intent = await runtime.intents.lockIntent(tx, operationId);
    if (intent?.resolution !== null || intent.reconciliationItemId !== null) return;
    await openReconciliation(runtime, tx, intent, 'SWEEP_ADVANCE_FAILED', {
      resolve: false,
      actor: RECONCILE_PAYMENTS_ACTOR,
    });
  });
}
