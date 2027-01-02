import type { Database, Transaction } from '@fixora/platform-database';
import { describeError } from '@fixora/platform-observability';
import type { JobRunContext, JobRunResult, ScheduledJob } from '@fixora/platform-scheduler';
import { isRecord } from '@fixora/shared-types';

import { evaluateEligibility } from '../../domain/state-machines/eligibility.js';
import type { EligibilityDecisionRow } from '../../infrastructure/repositories/job-repository.js';
import { readOutsideInputs } from './eligibility-inputs.js';
import type { SupplyJobRuntime } from './job-runtime.js';

/**
 * `EligibilityRecalculation` (FIX-SUP-004 D-9; specification sections 14 and 16): when the consumers
 * of `POLICY_VERSION_ACTIVATED`, `ELIGIBILITY_BLOCK_CREATED` and `ELIGIBILITY_BLOCK_CLEARED` have left
 * a request, this job re-evaluates every `ACTIVE` technician from the authoritative inputs (the
 * credentials and skills in `supply`, the three outside ports) through the same `evaluateEligibility`
 * and `readOutsideInputs` the query uses, and appends a row to `supply.eligibility_decisions` only
 * when the result differs from the latest stored one. The record is a history of the decision
 * (policy name and version, reason codes, time), never the source of truth: eligibility is computed
 * on every read, so a stale, missing or failed run cannot make anyone eligible.
 *
 * Requests are marked `DONE` only after a full pass with no failure; an interrupted or partial run
 * leaves them pending and the next run repeats the pass, which is safe (change-only appends). An
 * outside input that could not be read is such a failure: no decision is recorded for it. A
 * technician who is newly ineligible is logged by id and reason codes and counted; there is no
 * `OpsCase` to open yet (hand-off H-4). The job asks no other domain's table and writes only
 * `supply`.
 */

export const ELIGIBILITY_RECALCULATION_JOB_NAME = 'supply-eligibility-recalculation';

/** Requests and technicians per page: engineering bounds, not business values. */
export const RECALCULATION_REQUEST_PAGE = 200;
export const RECALCULATION_TECHNICIAN_PAGE = 100;

export interface EligibilityRecalculationSettings {
  readonly intervalMs: number;
  readonly runBoundMs: number;
}

const sameDecision = (
  latest: EligibilityDecisionRow,
  next: {
    readonly eligible: boolean;
    readonly reasons: readonly string[];
    readonly policyName: string | null;
    readonly policyVersion: number | null;
  },
): boolean =>
  latest.eligible === next.eligible &&
  latest.policyName === next.policyName &&
  latest.policyVersion === next.policyVersion &&
  latest.reasonCodes.length === next.reasons.length &&
  latest.reasonCodes.every((code, index) => code === next.reasons[index]);

export function createEligibilityRecalculationJob(deps: {
  readonly runtime: SupplyJobRuntime;
  readonly database: Pick<Database, 'transaction'>;
  readonly settings: EligibilityRecalculationSettings;
}): ScheduledJob {
  const owner = 'createEligibilityRecalculationJob';
  if (
    !isRecord(deps) ||
    !isRecord(deps.database) ||
    typeof deps.database.transaction !== 'function'
  ) {
    throw new TypeError(`${owner}: deps.database must be a Database`);
  }
  const { runtime, database, settings } = deps;
  const logger = runtime.logger.child({ job: ELIGIBILITY_RECALCULATION_JOB_NAME });

  /** One technician, one transaction: `true` when a new decision was recorded. */
  async function evaluate(tx: Transaction, technicianId: string): Promise<boolean> {
    const aggregate = await runtime.technicians.loadTechnician(tx, technicianId);
    if (aggregate?.technician.status !== 'ACTIVE') return false;
    const { technician } = aggregate;
    const own = await runtime.credentials.listCredentialsForTechnician(tx, technician.id);
    const held = await runtime.credentials.listCredentialsForContractor(
      tx,
      technician.contractorId,
    );
    const outside = await readOutsideInputs(runtime, tx, aggregate, { mustRead: true });
    const evaluatedAt = runtime.clock();
    const result = evaluateEligibility(technician.status, {
      ...outside,
      credentials: [...own, ...held],
      skillIds: aggregate.skillIds,
      now: evaluatedAt,
    });
    const latest = await runtime.jobs.latestDecision(tx, technician.id);
    if (latest !== undefined && sameDecision(latest, result)) return false;
    await runtime.jobs.recordDecision(tx, {
      technicianId: technician.id,
      eligible: result.eligible,
      reasonCodes: result.reasons,
      policyName: result.policyName,
      policyVersion: result.policyVersion,
      evaluatedAt,
    });
    if (!result.eligible && (latest === undefined || latest.eligible)) {
      runtime.counters.newlyIneligible.add(1, {});
      logger.warn('technician newly ineligible', {
        technician_id: technician.id,
        reason_codes: [...result.reasons],
      });
    }
    return true;
  }

  async function run(context: JobRunContext): Promise<JobRunResult> {
    const requests = await database.transaction((tx) =>
      runtime.jobs.listPendingRequests(tx, RECALCULATION_REQUEST_PAGE),
    );
    if (requests.length === 0) {
      return {
        outcome: 'succeeded',
        summary: { requests: 0, evaluated: 0, recorded: 0, failed: 0 },
      };
    }
    let evaluated = 0;
    let recorded = 0;
    let failed = 0;
    let after: string | undefined;
    for (;;) {
      const page = await database.transaction((tx) =>
        runtime.jobs.listActiveTechnicianIds(tx, after, RECALCULATION_TECHNICIAN_PAGE),
      );
      for (const technicianId of page) {
        if (context.signal.aborted || context.boundReached()) {
          logger.info('eligibility recalculation interrupted', { evaluated, recorded, failed });
          return {
            outcome: 'interrupted',
            summary: { requests: requests.length, evaluated, recorded, failed },
          };
        }
        evaluated += 1;
        try {
          if (await database.transaction((tx) => evaluate(tx, technicianId))) recorded += 1;
        } catch (error) {
          failed += 1;
          logger.error('eligibility recalculation failed', {
            technician_id: technicianId,
            ...describeError(error),
          });
        }
      }
      const last = page.at(-1);
      if (last === undefined || page.length < RECALCULATION_TECHNICIAN_PAGE) break;
      after = last;
    }
    if (failed === 0) {
      await database.transaction((tx) =>
        runtime.jobs.markRequestsDone(
          tx,
          requests.map((request) => request.id),
          runtime.clock(),
        ),
      );
    }
    // a persistent failure leaves the requests pending and is logged on every run: the escalation to
    // an OpsCase waits for Operations (hand-off H-4); until then the warn line and the count are it
    logger[failed > 0 ? 'warn' : 'info']('eligibility recalculation run', {
      requests: requests.length,
      evaluated,
      recorded,
      failed,
      requests_left_pending: failed > 0 ? requests.length : 0,
    });
    return {
      outcome: failed > 0 ? 'partial' : 'succeeded',
      summary: { requests: requests.length, evaluated, recorded, failed },
    };
  }

  return Object.freeze({
    name: ELIGIBILITY_RECALCULATION_JOB_NAME,
    intervalMs: settings.intervalMs,
    runBoundMs: settings.runBoundMs,
    run,
  });
}
