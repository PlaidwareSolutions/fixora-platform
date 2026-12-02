import type { Transaction } from '@fixora/platform-database';
import { isAppError } from '@fixora/platform-errors';
import { getContext, runWithContext } from '@fixora/platform-observability';

import type { Payout } from '../../domain/aggregates/model.js';
import {
  evaluatePayoutEligibility,
  markPayoutEligible,
  placePayoutHold,
} from '../../domain/state-machines/payout-operations.js';
import { RECONCILE_PAYMENTS_ACTOR } from './actors.js';
import { isWriteConflict } from './advance.js';
import { type PayoutRuntime, eligibilityFactsOf, releaseRuleOf } from './payout-commands.js';
import { handOver, requireDatabase } from './runtime.js';

/**
 * `EvaluatePayouts` (FIX-COM-002 Part 9, plan P3-D12 and P9-D1 to P9-D6; OD-W6-07 option A; Commerce
 * section 14): the job that evaluates each payout still `NOT_ELIGIBLE`, so a person does not have to
 * ask for every one. It runs with the record-only `ReconcilePayments` job, under that job's system
 * actor, one transaction per payout, with the rule and the inputs `EvaluatePayoutEligibility` reads.
 *
 * - Eligible: `NOT_ELIGIBLE -> ELIGIBLE -> HOLD` in one transaction, each move handed to the outbox
 *   writer, one audit row (`payout.eligibility.evaluate`) under the system actor.
 * - Not eligible: nothing is written, audited or published; the reasons are counted.
 * - **It never releases.** A payout in `HOLD` waits for a person's `ReleasePayout` (OD-W6-07 A); this
 *   module does not import the release.
 *
 * The release rule is asked of Trust & Risk only for a payout whose other inputs already hold, so a
 * payout that waits on its work or on a claim costs no policy decision. Batches walk the payouts by
 * id from where the last run of this process stopped, so payouts that stay not eligible never keep
 * later ones from being looked at. No amount, reference or id is logged; the summary holds counts.
 */
export const EVALUATE_PAYOUTS_SETTINGS = Object.freeze({
  /** Payouts per run (engineering constant). */
  batch: 100,
});

export interface PayoutEvaluationRun {
  readonly now?: Date;
  /** Stops between payouts (the runner's signal and bound). */
  readonly shouldStop?: () => boolean;
  readonly batch?: number;
}

export interface PayoutEvaluationSummary {
  readonly examined: number;
  /** Counts by outcome and by reason; never an id. */
  readonly outcomes: Readonly<Record<string, number>>;
  readonly interrupted: boolean;
}

const OPERATION = 'EvaluatePayoutEligibility';
const ACTOR = RECONCILE_PAYMENTS_ACTOR;
const RULE_ONLY = 'RELEASE_RULE_UNCONFIGURED';
/** Who asks Trust & Risk for the rule: the job's system actor. */
const POLICY_ACTOR = Object.freeze({ type: 'system' as const, id: ACTOR.id });

type Evaluated =
  | { readonly kind: 'HELD' }
  | { readonly kind: 'GONE' }
  | { readonly kind: 'NOT_ELIGIBLE'; readonly reasons: readonly string[] };

async function evaluateOne(
  runtime: PayoutRuntime,
  tx: Transaction,
  payoutId: string,
  now: Date,
): Promise<Evaluated> {
  const payout: Payout | undefined = await runtime.payoutRecords.loadPayout(tx, payoutId);
  // evaluated meanwhile by a person or by another replica
  if (payout?.state !== 'NOT_ELIGIBLE') return { kind: 'GONE' };
  const facts = await eligibilityFactsOf(runtime, tx, payout);
  // without the rule first: only a payout whose other inputs hold asks Trust & Risk for it
  const others = evaluatePayoutEligibility(payout, facts, null, now).reasons.filter(
    (reason) => reason !== RULE_ONLY,
  );
  if (others.length > 0) return { kind: 'NOT_ELIGIBLE', reasons: others };
  const rule = await releaseRuleOf(runtime, payout, POLICY_ACTOR);
  const evaluated = evaluatePayoutEligibility(payout, facts, rule, now);
  if (!evaluated.eligible) return { kind: 'NOT_ELIGIBLE', reasons: evaluated.reasons };
  const marked = markPayoutEligible(payout, { facts, rule, now });
  const eligible = await runtime.payoutRecords.savePayout(tx, marked.change);
  await handOver(runtime, tx, OPERATION, marked.transitions, ACTOR);
  const held = placePayoutHold(eligible);
  const after = await runtime.payoutRecords.savePayout(tx, held.change);
  await handOver(runtime, tx, OPERATION, held.transitions, ACTOR);
  await runtime.audit(tx, {
    actor: { type: ACTOR.type, id: ACTOR.id },
    action: 'payout.eligibility.evaluate',
    resource: { type: 'payout', id: payout.id },
    before: { state: payout.state, version: payout.version },
    after: {
      state: after.state,
      version: after.version,
      eligible: true,
      rule_policy_name: evaluated.rule?.policyName ?? null,
      rule_policy_version: evaluated.rule?.policyVersion ?? null,
    },
  });
  return { kind: 'HELD' };
}

/**
 * The job of one process. It keeps where its last batch stopped (an id, in memory only): a restart
 * or another replica starts from the first payout again, which costs a repeated evaluation and
 * changes nothing (each move is saved onto the version it was computed from).
 */
export function createEvaluatePayoutsSweep(
  runtime: PayoutRuntime,
): (run?: PayoutEvaluationRun) => Promise<PayoutEvaluationSummary> {
  let afterId: string | undefined;

  async function sweep(run: PayoutEvaluationRun): Promise<PayoutEvaluationSummary> {
    const outcomes: Record<string, number> = {};
    const count = (key: string): void => {
      outcomes[key] = (outcomes[key] ?? 0) + 1;
    };
    const summary = (examined: number, interrupted: boolean): PayoutEvaluationSummary =>
      Object.freeze({ examined, outcomes: Object.freeze(outcomes), interrupted });
    if (run.shouldStop?.() === true) return summary(0, true);
    const database = requireDatabase(runtime);
    const now = run.now ?? runtime.clock();
    const limit = run.batch ?? EVALUATE_PAYOUTS_SETTINGS.batch;
    const from = afterId;
    const candidates = await database.transaction((tx) =>
      runtime.payoutRecords.listPayoutsAwaitingEvaluation(tx, {
        ...(from === undefined ? {} : { afterId: from }),
        limit,
      }),
    );
    const codes = new Set<string>();
    let examined = 0;
    let interrupted = false;
    for (const candidate of candidates) {
      if (run.shouldStop?.() === true) {
        interrupted = true;
        break;
      }
      examined += 1;
      afterId = candidate.id;
      try {
        const evaluated = await database.transaction((tx) =>
          evaluateOne(runtime, tx, candidate.id, now),
        );
        if (evaluated.kind === 'HELD') count('evaluation_held');
        else if (evaluated.kind === 'GONE') count('evaluation_already_evaluated');
        else {
          count('evaluation_not_eligible');
          for (const reason of evaluated.reasons)
            count(`evaluation_reason_${reason.toLowerCase()}`);
        }
      } catch (error) {
        // a payout another writer moved meanwhile is looked at again on a later run
        if (isWriteConflict(error)) {
          count('evaluation_conflict');
          continue;
        }
        codes.add(isAppError(error) ? error.code : 'INTERNAL');
        count('evaluation_failed');
      }
    }
    // the end was reached: the next run starts from the first payout again
    if (!interrupted && candidates.length < limit) afterId = undefined;
    if (codes.size > 0) {
      try {
        runtime.logger.warn('commerce evaluate-payouts: payouts were not evaluated', {
          operation: 'EvaluatePayouts',
          failed: outcomes.evaluation_failed ?? 0,
          error_codes: [...codes].sort().join(','),
        });
      } catch {
        // telemetry never fails the work it observes
      }
    }
    return summary(examined, interrupted);
  }

  return (run: PayoutEvaluationRun = {}) =>
    getContext() !== undefined
      ? sweep(run)
      : runWithContext({ correlation_id: runtime.newId() }, () => sweep(run));
}
