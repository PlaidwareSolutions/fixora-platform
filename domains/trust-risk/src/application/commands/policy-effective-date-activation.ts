import type { Database } from '@fixora/platform-database';
import { isAppError } from '@fixora/platform-errors';
import { systemActorId } from '@fixora/platform-events';
import type { Logger, Telemetry } from '@fixora/platform-observability';
import type { Outbox } from '@fixora/platform-outbox';
import type {
  JobRunContext,
  JobRunResult,
  RunOutcome,
  ScheduledJob,
} from '@fixora/platform-scheduler';
import { isRecord } from '@fixora/shared-types';

import type { PolicyVersionRepository } from '../../domain/aggregates/policy-version-repository.js';
import type {
  PolicyWindowReadRepository,
  WindowClosedVersionRef,
} from '../../domain/aggregates/policy-version-read-repository.js';
import {
  POLICY_EFFECTIVE_DATE_FAILED,
  POLICY_WINDOW_CLOSED_ACTIVE,
} from '../../domain/state-machines/lifecycle-metrics.js';
import type { DeclaredPolicies } from '../../domain/value-objects/declared-policies.js';
import { policyWindowReadRepository } from '../../infrastructure/repositories/policy-version-read-repository.js';
import {
  type AuditWriter,
  POLICY_EFFECTIVE_DATE_ACTOR_KEY,
  countRetired,
  errorCodeOf,
} from './command-support.js';
import { EFFECTIVE_WINDOW_CLOSED, createRetirePolicyVersion } from './retire-policy-version.js';

/**
 * `PolicyEffectiveDateActivation` (FIX-RISK-004 decisions D7, D8 and D11; ADR-0010 PE-16;
 * Trust & Risk specification section 16): housekeeping on the FIX-DATA-007 scheduler of
 * `fixora-worker`. Correctness never depends on it: resolution uses the state and the window
 * (PE-4), so an expired version stops applying on time whether or not this job has run; only its
 * state change and its `POLICY_VERSION_RETIRED` wait for the next run.
 *
 * One run takes `at` once from the clock, reads at most `POLICY_EFFECTIVE_DATE_BATCH` `ACTIVE`
 * versions whose `effective_to` is at or before `at` (oldest end first), and retires each through
 * `RetirePolicyVersion` in a transaction of its own, as the registered system actor
 * `trust-risk.policy-effective-date-activation` with the fixed reason `EFFECTIVE_WINDOW_CLOSED`, so
 * the state change, its audit row and its event commit together. Between versions it stops on the
 * scheduler's signal or its run bound (`interrupted`). A version another path retired or changed
 * first (`VERSION_CONFLICT`, `POLICY_VERSION_TRANSITION_INVALID`) is `skipped`; the next run reads
 * it again. Any other failure rolls back that version only, is logged at `error` with the version
 * identifier, the code and the consecutive failures of that version in this process, is counted,
 * and the run goes on. The summary holds counts only. A run is idempotent: a `RETIRED` version is
 * never selected again.
 */

/** The scheduled job's name (`platform.scheduled_jobs.job_name`, the scheduler's `job` label). */
export const POLICY_EFFECTIVE_DATE_JOB_NAME = 'policy-effective-date-activation';

/**
 * The most versions one run retires (D8): an engineering bound that keeps a run short, not a
 * business threshold. A fuller backlog continues on the next run.
 */
export const POLICY_EFFECTIVE_DATE_BATCH = 100;

/** The fixed message of the per-run line and of each failed version's line. */
export const POLICY_EFFECTIVE_DATE_RUN_MESSAGE = 'policy effective-date run finished';
export const POLICY_EFFECTIVE_DATE_FAILURE_MESSAGE =
  'policy effective-date retirement failed; the version rolled back and the run continues';

/** The codes that mean another path retired or changed the version first. */
const SKIPPED_CODES: readonly string[] = ['VERSION_CONFLICT', 'POLICY_VERSION_TRANSITION_INVALID'];

export interface PolicyEffectiveDateSettings {
  /** From the end of one run to the start of the next, in milliseconds. */
  readonly intervalMs: number;
  /** How long one run may take, shorter than the interval; the lease lasts twice this. */
  readonly runBoundMs: number;
}

export interface PolicyEffectiveDateJobDeps {
  /** Trust & Risk's connection; each version is retired in a transaction of its own. */
  readonly database: Pick<Database, 'transaction'>;
  /** The transactional outbox over the loaded event contracts. */
  readonly outbox: Outbox;
  /** The declared policies, from `createDeclaredPolicies`. */
  readonly declared: DeclaredPolicies;
  readonly logger: Logger;
  readonly telemetry: Telemetry;
  readonly settings: PolicyEffectiveDateSettings;
  /** The job clock, also the retire command's; the system clock by default. */
  readonly clock?: () => Date;
  /** Test-only: a wrapper over the job's reads. */
  readonly reads?: PolicyWindowReadRepository;
  /** Test-only: the retire command's version repository and audit writer (fault injection). */
  readonly versions?: PolicyVersionRepository;
  readonly audit?: AuditWriter;
}

/** The counts-only summary of one run. */
export interface PolicyEffectiveDateSummary {
  readonly selected: number;
  readonly retired: number;
  readonly skipped: number;
  readonly failed: number;
  /** The selection was full: more versions may be due, and the next run continues. */
  readonly limited: boolean;
}

const wholeIn = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;

function assertSettings(settings: unknown): asserts settings is PolicyEffectiveDateSettings {
  if (
    !isRecord(settings) ||
    !wholeIn(settings.intervalMs, 1, 2_147_483_647) ||
    !wholeIn(settings.runBoundMs, 1, Number.MAX_SAFE_INTEGER) ||
    settings.runBoundMs >= settings.intervalMs
  ) {
    throw new TypeError(
      'createPolicyEffectiveDateJob: settings must hold a positive intervalMs and a shorter positive runBoundMs',
    );
  }
}

/** Whether the run must stop before the next version: the scheduler's signal or the run bound. */
const stopped = (context: JobRunContext): boolean =>
  context.signal.aborted || context.boundReached();

/**
 * Builds the job. A missing or wrong dependency is a `TypeError` at construction (the retire
 * command checks the outbox, the declared set, the logger and the telemetry), so the worker fails
 * at startup rather than at the first run.
 */
export function createPolicyEffectiveDateJob(deps: PolicyEffectiveDateJobDeps): ScheduledJob {
  const owner = 'createPolicyEffectiveDateJob';
  if (!isRecord(deps)) throw new TypeError(`${owner}: deps must be an object`);
  const { database } = deps;
  if (!isRecord(database) || typeof database.transaction !== 'function') {
    throw new TypeError(`${owner}: deps.database must be a Database`);
  }
  assertSettings(deps.settings);
  const clock = deps.clock ?? (() => new Date());
  if (typeof clock !== 'function') throw new TypeError(`${owner}: deps.clock must be a function`);
  const reads = deps.reads ?? policyWindowReadRepository;
  const retire = createRetirePolicyVersion({
    declared: deps.declared,
    outbox: deps.outbox,
    logger: deps.logger,
    telemetry: deps.telemetry,
    clock,
    ...(deps.versions === undefined ? {} : { versions: deps.versions }),
    ...(deps.audit === undefined ? {} : { audit: deps.audit }),
  });
  const { logger, telemetry, settings } = deps;
  const actor = Object.freeze({
    type: 'system' as const,
    id: systemActorId(POLICY_EFFECTIVE_DATE_ACTOR_KEY),
  });
  const observe = (record: () => void): void => {
    try {
      record();
    } catch {
      // telemetry and logs never change an outcome
    }
  };
  /** Consecutive failed retirements per version, in this process; cleared when it leaves the list. */
  const consecutive = new Map<string, number>();

  const now = (): Date => {
    const at: unknown = clock();
    if (!(at instanceof Date) || Number.isNaN(at.getTime())) {
      throw new TypeError(`${owner}: deps.clock must return a valid Date`);
    }
    return new Date(at.getTime());
  };

  /** One version in one transaction; how it ended. */
  async function retireOne(ref: WindowClosedVersionRef): Promise<'retired' | 'skipped' | 'failed'> {
    try {
      await database.transaction((tx) =>
        retire.handle(tx, {
          versionId: ref.id,
          expectedVersion: ref.version,
          reason: EFFECTIVE_WINDOW_CLOSED,
          actor,
        }),
      );
      consecutive.delete(ref.id);
      countRetired(telemetry, 'window');
      return 'retired';
    } catch (error) {
      const code = errorCodeOf(error);
      if (isAppError(error) && SKIPPED_CODES.includes(error.code)) {
        consecutive.delete(ref.id);
        return 'skipped';
      }
      const attempts = (consecutive.get(ref.id) ?? 0) + 1;
      consecutive.set(ref.id, attempts);
      observe(() => {
        telemetry.counter(POLICY_EFFECTIVE_DATE_FAILED).add(1, { error_code: code });
      });
      observe(() => {
        logger.error(POLICY_EFFECTIVE_DATE_FAILURE_MESSAGE, {
          domain: 'trust-risk',
          job: POLICY_EFFECTIVE_DATE_JOB_NAME,
          policy_version_id: ref.id,
          error_code: code,
          consecutive_failures: attempts,
        });
      });
      return 'failed';
    }
  }

  return Object.freeze({
    name: POLICY_EFFECTIVE_DATE_JOB_NAME,
    intervalMs: settings.intervalMs,
    runBoundMs: settings.runBoundMs,
    async run(context: JobRunContext): Promise<JobRunResult> {
      if (stopped(context)) {
        return Object.freeze({
          outcome: 'interrupted',
          summary: { selected: 0, retired: 0, skipped: 0, failed: 0, limited: false },
        });
      }
      const at = now();
      const due = await database.transaction((tx) =>
        reads.listWindowClosed(tx, at, POLICY_EFFECTIVE_DATE_BATCH),
      );
      let retired = 0;
      let skipped = 0;
      let failed = 0;
      let interrupted = false;
      for (const ref of due) {
        if (stopped(context)) {
          interrupted = true;
          break;
        }
        const result = await retireOne(ref);
        if (result === 'retired') retired += 1;
        else if (result === 'skipped') skipped += 1;
        else failed += 1;
      }
      // forget versions no longer due, so the map cannot grow without bound
      const selectedIds = new Set(due.map((ref) => ref.id));
      for (const id of consecutive.keys()) if (!selectedIds.has(id)) consecutive.delete(id);

      if (!context.signal.aborted) {
        try {
          const remaining = await database.transaction((tx) => reads.countWindowClosed(tx, at));
          observe(() => {
            telemetry.gauge(POLICY_WINDOW_CLOSED_ACTIVE).set(remaining);
          });
        } catch (error) {
          observe(() => {
            logger.warn('policy effective-date health read failed', {
              domain: 'trust-risk',
              job: POLICY_EFFECTIVE_DATE_JOB_NAME,
              error_code: errorCodeOf(error),
            });
          });
        }
      }
      const summary: PolicyEffectiveDateSummary = {
        selected: due.length,
        retired,
        skipped,
        failed,
        limited: due.length === POLICY_EFFECTIVE_DATE_BATCH,
      };
      const outcome: RunOutcome = interrupted
        ? 'interrupted'
        : failed === 0
          ? 'succeeded'
          : failed === due.length
            ? 'failed'
            : 'partial';
      observe(() => {
        logger.info(POLICY_EFFECTIVE_DATE_RUN_MESSAGE, {
          domain: 'trust-risk',
          job: POLICY_EFFECTIVE_DATE_JOB_NAME,
          outcome,
          at: at.toISOString(),
          ...summary,
        });
      });
      return Object.freeze({ outcome, summary: { ...summary } });
    },
  });
}
