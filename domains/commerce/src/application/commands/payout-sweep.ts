import type { Transaction } from '@fixora/platform-database';
import { isAppError } from '@fixora/platform-errors';
import { getContext, runWithContext } from '@fixora/platform-observability';
import { listCallsSharingAnswer } from '@fixora/platform-payments';

import type { PayoutReleaseIntent } from '../../domain/aggregates/model.js';
import { RECONCILE_PAYMENTS_ACTOR } from './actors.js';
import type { AdvanceOutcome } from './advance.js';
import { advancePayoutRelease, openItem, openItemForRelease } from './payout-advance.js';
import type { PayoutRuntime } from './payout-commands.js';
import { showUndecidedRequest } from './payout-outcome.js';
import { openSilenceItem } from './payout-silence.js';
import { showStuckPayout } from './payout-stuck.js';
import { requireDatabase } from './runtime.js';
import { RECONCILE_PAYMENTS_SETTINGS, type SweepRun, type SweepSummary } from './sweep.js';

export const SILENT_PAYOUT_SETTINGS = Object.freeze({
  /**
   * How long a released payout may go without a paid or failed report before a person is told. An
   * engineering setting, not a promise to anyone: long enough for a bank transfer over a weekend and
   * for the provider's own days of webhook retries, so an ordinary payout is never listed.
   */
  silentMs: 7 * 24 * 60 * 60 * 1000,
});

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
 * G-COM-002-10: it then hands each payout `RELEASED` for `silentMs` with no paid or failed report to
 * a person, once (`PROVIDER_OUTCOME_UNKNOWN`). It asks the provider nothing: only a person may
 * (ADR-0019 PC-5, amendment 2026-12-24).
 *
 * G-COM-005-9: a payout stuck in `RELEASE_PENDING` that no open item shows gets one again. G-COM-005-19:
 * so does a request that was sent again and whose outcome is undecided. G-COM-005-56: and so does any request
 * that a report was not applied to, when its outcome is undecided or its payout contested.
 *
 * The outcome keys carry the prefix `payout_`; the summary holds counts only.
 */
/** Up to which request the last run looked, as this process remembers it. */
const LOOKED_AT = new WeakMap<PayoutRuntime, string>();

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
  const limit = run.batch ?? RECONCILE_PAYMENTS_SETTINGS.batch;
  /** Hands each listed release to a person; one that fails is counted and left for the next run. */
  const show = async (
    list: (tx: Transaction) => Promise<readonly PayoutReleaseIntent[]>,
    hand: (runtime: PayoutRuntime, operationId: string) => Promise<string | undefined>,
  ): Promise<void> => {
    if (interrupted) return;
    for (const intent of await database.transaction(list)) {
      if (run.shouldStop?.() === true) {
        interrupted = true;
        return;
      }
      examined += 1;
      try {
        count((await hand(runtime, intent.operationId)) ?? 'payout_resolved');
      } catch (error) {
        count('payout_failed');
        codes.add(isAppError(error) ? error.code : 'INTERNAL');
      }
    }
  };
  // G-COM-005-9 first: these payouts cannot move at all until a person sees them
  await show(
    (tx) => runtime.releaseIntents.listUnshownStuckReleases(tx, { limit }),
    showStuckPayout,
  );
  // G-COM-005-19: nor may these be asked for again until the provider's record settles them
  await show(
    (tx) => runtime.releaseIntents.listUnshownRepeats(tx, { limit }),
    showUndecidedRequest,
  );
  // G-COM-005-56: page by page, because most of what is listed was settled long ago
  const unapplied = {
    reportedBefore: new Date(now.getTime() - margin),
    limit,
    after: LOOKED_AT.get(runtime) ?? null,
  };
  // no report may ever tell of these; saved answers that cannot be read stop only their own part
  let sharing: readonly string[] = [];
  try {
    sharing = await database.transaction((tx) => listCallsSharingAnswer(tx, 'createPayout'));
  } catch (error) {
    count('payout_failed');
    codes.add(isAppError(error) ? error.code : 'INTERNAL');
  }
  let page: readonly PayoutReleaseIntent[] = [];
  await show(async (tx) => {
    page = await runtime.releaseIntents.listReleasesOfUnappliedReports(tx, {
      ...unapplied,
      alsoOperationIds: sharing,
    });
    return page;
  }, showUndecidedRequest);
  if (!interrupted) {
    const last = page.length === limit ? page.at(-1) : undefined;
    if (last === undefined) LOOKED_AT.delete(runtime);
    else LOOKED_AT.set(runtime, last.operationId);
  }
  await show(
    (tx) =>
      runtime.releaseIntents.listSilentReleases(tx, {
        releasedBefore: new Date(now.getTime() - SILENT_PAYOUT_SETTINGS.silentMs),
        limit,
      }),
    handSilentToPerson,
  );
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

/** Under the release's lock: still released and still nobody's, or nothing is opened. */
async function handSilentToPerson(
  runtime: PayoutRuntime,
  operationId: string,
): Promise<string | undefined> {
  return requireDatabase(runtime).transaction(async (tx) => {
    const intent = await runtime.releaseIntents.lockReleaseIntent(tx, operationId);
    if (intent === undefined) throw new Error('payout sweep: the intent vanished');
    const payout = await runtime.payoutRecords.loadPayout(tx, intent.payoutId);
    if (payout?.state !== 'RELEASED') return undefined;
    if ((await openSilenceItem(runtime, tx, intent)) !== undefined) return undefined;
    await openItemForRelease(runtime, tx, { intent, payout }, 'PROVIDER_OUTCOME_UNKNOWN', {
      actor: RECONCILE_PAYMENTS_ACTOR,
    });
    return 'payout_item_released_not_reported';
  });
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
