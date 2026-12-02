import { isAppError } from '@fixora/platform-errors';
import { getContext, runWithContext } from '@fixora/platform-observability';

import { RECONCILE_PAYMENTS_ACTOR } from './actors.js';
import type { AdvanceOutcome } from './advance.js';
import { advancePayoutRelease, openItem } from './payout-advance.js';
import type { PayoutRuntime } from './payout-commands.js';
import { requireDatabase } from './runtime.js';
import { RECONCILE_PAYMENTS_SETTINGS, type SweepRun, type SweepSummary } from './sweep.js';

/**
 * `ReconcilePayments`, the payout half (FIX-COM-002 Part 6, plan P6-D1 to P6-D3; G-COM-002-8;
 * ADR-0019 PC-4, PC-5): the sweep of payout release intents that nothing resolved and nothing
 * handed to a person. As the payment half (`sweep.ts`), each run lists the unresolved intents with
 * no reconciliation item asked before `now - margin`, oldest first, and advances each
 * **record-only**: no provider is needed, none is called, only Fixora's own call record is read.
 *
 * - a call never claimed (the release's after-commit step never ran) opens `PROVIDER_CALL_NOT_SENT`;
 *   the intent stays open and nothing is sent: a payout is released by a person only (OD-W6-07 A);
 * - an answered call with no Commerce step is applied through the FIX-COM-003 operation and audited
 *   under the job's actor;
 * - a call still `PENDING` past the margin (no webhook settled it) opens `PROVIDER_OUTCOME_UNKNOWN`;
 *   the intent stays open, so a late webhook is still applied;
 * - every other outcome opens the item the advance opens. Nothing is retried automatically.
 *
 * The outcome keys carry the prefix `payout_`; the summary holds counts only.
 */
function keyOf(outcome: AdvanceOutcome): string {
  switch (outcome.kind) {
    case 'APPLIED':
      return 'payout_applied';
    case 'ALREADY_APPLIED':
      return 'payout_already_applied';
    case 'WAITING':
      return 'payout_waiting';
    case 'RESOLVED':
      return 'payout_resolved';
    case 'RECONCILIATION':
      return `payout_item_${outcome.reconciliationKind.toLowerCase()}`;
  }
}

/** One run. Never rejects for one intent; an intent whose advance throws is handed to a person. */
export async function reconcilePayoutReleasesSweep(
  runtime: PayoutRuntime,
  run: SweepRun = {},
): Promise<SweepSummary> {
  if (getContext() !== undefined) return sweep(runtime, run);
  return runWithContext({ correlation_id: runtime.newId() }, () => sweep(runtime, run));
}

async function sweep(runtime: PayoutRuntime, run: SweepRun): Promise<SweepSummary> {
  const database = requireDatabase(runtime);
  const now = run.now ?? runtime.clock();
  const margin = run.marginMs ?? RECONCILE_PAYMENTS_SETTINGS.marginMs;
  const candidates = await database.transaction((tx) =>
    runtime.releaseIntents.listReleaseSweepCandidates(tx, {
      askedBefore: new Date(now.getTime() - margin),
      limit: run.batch ?? RECONCILE_PAYMENTS_SETTINGS.batch,
    }),
  );
  const outcomes: Record<string, number> = {};
  const count = (key: string): void => {
    outcomes[key] = (outcomes[key] ?? 0) + 1;
  };
  const codes = new Set<string>();
  let examined = 0;
  let interrupted = false;
  for (const intent of candidates) {
    if (run.shouldStop?.() === true) {
      interrupted = true;
      break;
    }
    examined += 1;
    try {
      count(
        keyOf(
          await advancePayoutRelease(runtime, intent.operationId, {
            recordOnly: true,
            actor: RECONCILE_PAYMENTS_ACTOR,
          }),
        ),
      );
    } catch (error) {
      count('payout_failed');
      codes.add(isAppError(error) ? error.code : 'INTERNAL');
      // one failed attempt (the payment half's rule): the intent goes to a person, so it leaves the
      // candidate list and cannot head every later batch
      try {
        await handToPerson(runtime, intent.operationId);
        count('payout_item_sweep_advance_failed');
      } catch {
        count('payout_handoff_failed');
      }
    }
  }
  if (codes.size > 0) {
    try {
      // counts and stable codes only, never an id
      runtime.logger.warn('commerce reconcile-payments: payout releases were not advanced', {
        operation: 'ReconcilePayments',
        failed: outcomes.payout_failed ?? 0,
        error_codes: [...codes].sort().join(','),
      });
    } catch {
      // telemetry never fails the work it observes
    }
  }
  return Object.freeze({ examined, outcomes: Object.freeze(outcomes), interrupted });
}

async function handToPerson(runtime: PayoutRuntime, operationId: string): Promise<void> {
  await requireDatabase(runtime).transaction(async (tx) => {
    const intent = await runtime.releaseIntents.lockReleaseIntent(tx, operationId);
    if (intent?.resolution !== null || intent.reconciliationItemId !== null) return;
    const payout = await runtime.payoutRecords.loadPayout(tx, intent.payoutId);
    if (payout === undefined) throw new Error('payout sweep: the intent names no payout');
    await openItem(runtime, tx, intent, payout, 'SWEEP_ADVANCE_FAILED', {
      resolve: false,
      actor: RECONCILE_PAYMENTS_ACTOR,
    });
  });
}
