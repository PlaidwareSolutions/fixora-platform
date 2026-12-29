import type { Database } from '@fixora/platform-database';
import { SYSTEM_ACTORS, systemActorId } from '@fixora/platform-events';
import type { LogFields, Logger } from '@fixora/platform-observability';
import type { JobRunContext, JobRunResult, ScheduledJob } from '@fixora/platform-scheduler';
import { isRecord } from '@fixora/shared-types';

import { errorCodeOf } from './command-support.js';
import {
  DELETION_SWEEP_ACTOR_KEY,
  type DeletionDeps,
  type DeletionSweepSummary,
  runDeletionSweep,
} from './deletion-protocol.js';

/**
 * The scheduled form of `runDeletionSweep` (FIX-PROD-005; ADR-0017 phase 2). One run settles, in
 * batches, the decisions whose veto window ended (cleared, or vetoed when a hold is active now) and
 * re-opens the vetoes whose hold was released. **It erases nothing**: it answers the domain that
 * asked, through the outbox, and only that domain's own erasure pass deletes.
 *
 * Each batch is one transaction. A failed hold read rolls its batch back and ends the run as
 * `failed`: nothing is cleared on an unknown answer, and the next run reads again. The batches that
 * committed before it stay, since each answer in them was read and written together.
 *
 * The cadence and the batch are engineering constants (no variable, no deployment change). The veto
 * window is not here: it is the ACTIVE `trust-risk.deletion-veto-window` version's, stored on the
 * decision when the request was recorded.
 */

export const DELETION_SWEEP_JOB_NAME = 'trust-risk-deletion-sweep';

/** The fixed message of the line a run writes when it settled or re-opened something. */
export const DELETION_SWEEP_REPORT_MESSAGE = 'deletion sweep settled decisions';

/** Every five minutes, at most four, fifty decisions of each kind in one transaction. */
export const DELETION_SWEEP_SETTINGS = Object.freeze({
  intervalMs: 300_000,
  runBoundMs: 240_000,
  batchSize: 50,
});

export interface DeletionSweepJobDeps extends DeletionDeps {
  /** Trust & Risk's connection; each batch is one transaction of its own. */
  readonly database: Pick<Database, 'transaction'>;
}

export function createDeletionSweepJob(deps: DeletionSweepJobDeps): ScheduledJob {
  const owner = 'createDeletionSweepJob';
  if (!isRecord(deps)) throw new TypeError(`${owner}: deps must be an object`);
  const { database, logger } = deps;
  if (!isRecord(database) || typeof database.transaction !== 'function') {
    throw new TypeError(`${owner}: deps.database must be a Database`);
  }
  if (!isRecord(deps.outbox) || typeof deps.outbox.append !== 'function') {
    throw new TypeError(`${owner}: deps.outbox must be an Outbox`);
  }
  if (!isRecord(logger) || typeof logger.info !== 'function' || typeof logger.warn !== 'function') {
    throw new TypeError(`${owner}: deps.logger must be a Logger`);
  }
  const clock = deps.clock ?? (() => new Date());
  if (typeof clock !== 'function') throw new TypeError(`${owner}: deps.clock must be a function`);
  const actor = Object.freeze({
    type: 'system' as const,
    id: systemActorId(DELETION_SWEEP_ACTOR_KEY, deps.registry ?? SYSTEM_ACTORS),
  });
  const { batchSize } = DELETION_SWEEP_SETTINGS;

  const log = (level: 'info' | 'warn', message: string, fields: LogFields): void => {
    try {
      (logger as Logger)[level](message, {
        domain: 'trust-risk',
        job: DELETION_SWEEP_JOB_NAME,
        ...fields,
      });
    } catch {
      // a failing logger never changes an outcome
    }
  };

  return Object.freeze({
    name: DELETION_SWEEP_JOB_NAME,
    intervalMs: DELETION_SWEEP_SETTINGS.intervalMs,
    runBoundMs: DELETION_SWEEP_SETTINGS.runBoundMs,
    async run(context: JobRunContext): Promise<JobRunResult> {
      const total = { cleared: 0, vetoed: 0, reopened: 0 };
      const finish = (
        outcome: JobRunResult['outcome'],
        extra: Readonly<Record<string, string>> = {},
      ): JobRunResult => {
        // counts only: no line of this job names a person or an intent
        if (total.cleared + total.vetoed + total.reopened > 0) {
          log('info', DELETION_SWEEP_REPORT_MESSAGE, { ...total });
        }
        return Object.freeze({ outcome, summary: { ...total, ...extra } });
      };
      for (;;) {
        if (context.signal.aborted || context.boundReached()) return finish('interrupted');
        let batch: DeletionSweepSummary;
        try {
          batch = await database.transaction((tx) =>
            runDeletionSweep(deps, tx, { actor, asOf: clock(), batchSize }),
          );
        } catch (error) {
          const code = errorCodeOf(error);
          log('warn', 'deletion sweep failed; nothing of this batch was settled', {
            error_code: code,
          });
          return finish('failed', { error_code: code });
        }
        total.cleared += batch.cleared;
        total.vetoed += batch.vetoed;
        total.reopened += batch.reopened;
        // a full batch of either kind may have more behind it; a settled row never comes back
        if (batch.cleared + batch.vetoed < batchSize && batch.reopened < batchSize) {
          return finish('succeeded');
        }
      }
    },
  });
}
