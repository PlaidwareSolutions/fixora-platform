import type { Transaction } from '@fixora/platform-database';
import { activeRetentionClass, windowParams } from '@fixora/platform-retention';

import { systemActorOf, type GrowthRuntime } from '../commands/runtime.js';
import { intentFields } from '../events/consumers.js';

/**
 * ADR-0017 phase 3 for Growth (FIX-GROW-004 Part A plan D-7, D-8): for each tombstone CLEARED and
 * past its window (oldest window first, at most `batchSize`), in a transaction of its own: lock and
 * re-read it (a veto that arrived since wins), delete the person's attributions, campaign recipients
 * and lifecycle state, and mark it DELETED. A tombstone that cannot be erased is rolled back and
 * retained (counted, never completed). Then the re-sweep: a row of a person erased within the
 * consumer redelivery horizon (one written by a delivery that was already running) is removed.
 * Exposed on the worker object and NOT scheduled (the account-erasure runbook's step 2 composes it,
 * as Engagement's). Kept: the staff columns of campaigns, versions, audiences and segments (D-8),
 * the audit rows and the outbox rows, each naming a person by internal id alone, which Customer &
 * Identity's erasure makes anonymous (FD-14 statement 3).
 */

export const ERASURE_HARD_DELETE_ACTOR = 'growth.erasure-hard-delete';
const CONSUMER_MARKER_CLASS_ID = 'consumer-dedupe-marker';

export interface ErasurePassResult {
  readonly erased: number;
  readonly retained: number;
  /** DELETED tombstones whose person had a row again, which the re-sweep removed. */
  readonly swept: number;
}

/**
 * How long after an erasure the pass keeps re-sweeping its person: the platform's consumer
 * redelivery horizon, the window of the consumer-dedupe-marker class (FD-14 statement 8), read from
 * the retention registry rather than written here (the FIX-ENG-004 review M-3 reading).
 */
export function resweepHorizonMs(): number {
  const window = activeRetentionClass(CONSUMER_MARKER_CLASS_ID).window;
  const { years, days } = windowParams(window);
  return (years * 366 + days) * 86_400_000; // a year read at its longest
}

function warn(runtime: GrowthRuntime, message: string, error: unknown): void {
  try {
    runtime.logger.warn(message, {
      error_class: error instanceof Error ? error.name : 'unknown',
    });
  } catch {
    // telemetry never fails the pass
  }
}

export async function runErasureHardDeletePass(
  runtime: GrowthRuntime,
  database: { transaction<T>(work: (tx: Transaction) => Promise<T>): Promise<T> },
  options: { readonly batchSize: number },
): Promise<ErasurePassResult> {
  if (
    !Number.isSafeInteger(options.batchSize) ||
    options.batchSize < 1 ||
    options.batchSize > 500
  ) {
    throw new TypeError('runErasureHardDeletePass: batchSize must be an integer from 1 to 500');
  }
  const actor = systemActorOf(runtime, ERASURE_HARD_DELETE_ACTOR);
  const { erasures } = runtime.repositories;
  const asOf = runtime.clock();
  const due = await database.transaction((tx) =>
    erasures.listErasable(tx, asOf, options.batchSize),
  );
  let erased = 0;
  let retained = 0;
  for (const candidate of due) {
    try {
      const done = await database.transaction(async (tx) => {
        const intent = await erasures.lockIntent(tx, candidate.id);
        if (
          intent?.phase !== 'CLEARED' ||
          intent.erasableFrom === null ||
          intent.erasableFrom.getTime() > asOf.getTime()
        ) {
          return false;
        }
        const counts = await erasures.deleteUserRecords(tx, intent.userId);
        const deleted = await erasures.saveIntent(tx, {
          ...intentFields(intent),
          phase: 'DELETED',
          deletedAt: runtime.clock(),
        });
        await runtime.audit(tx, {
          actor: { type: 'system', id: actor.actorId },
          action: 'growth.erasure.deleted',
          resource: { type: 'erasure_intent', id: deleted.id },
          before: { phase: intent.phase },
          after: {
            phase: deleted.phase,
            attributions: counts.attributions,
            campaign_recipients: counts.recipients,
            lifecycle_states: counts.lifecycleStates,
          },
        });
        return true;
      });
      if (done) erased += 1;
      else retained += 1;
    } catch (error) {
      retained += 1;
      warn(runtime, 'growth erasure retained', error);
    }
  }
  let swept = 0;
  const since = new Date(asOf.getTime() - resweepHorizonMs());
  const recent = await database.transaction((tx) =>
    erasures.listRecentlyErased(tx, since, options.batchSize),
  );
  for (const intent of recent) {
    try {
      const counts = await database.transaction((tx) =>
        erasures.deleteUserRecords(tx, intent.userId),
      );
      if (counts.attributions + counts.recipients + counts.lifecycleStates > 0) swept += 1;
    } catch (error) {
      retained += 1;
      warn(runtime, 'growth erasure re-sweep failed', error);
    }
  }
  return Object.freeze({ erased, retained, swept });
}
