import { money } from '@fixora/money';
import type { Transaction } from '@fixora/platform-database';
import { isAppError } from '@fixora/platform-errors';
import { getContext, runWithContext } from '@fixora/platform-observability';

import type { CheckFailureRepository, Payout } from '../../domain/aggregates/model.js';
import {
  type PayoutEligibilityFacts,
  evaluatePayoutEligibility,
  markPayoutEligible,
  placePayoutHold,
} from '../../domain/state-machines/payout-operations.js';
import { RECONCILE_PAYMENTS_ACTOR } from './actors.js';
import { type ReconciliationKind, isWriteConflict } from './advance.js';
import { CHECK_ALERT_SETTINGS } from './check-alerts.js';
import { tellOfHeldPayouts } from './held-payouts.js';
import { askPayeeStatus, tellOfPayee } from './payee-status.js';
import {
  type PayoutRuntime,
  eligibilityFactsOf,
  releaseRuleOf,
  standingReleaseRuleOf,
} from './payout-commands.js';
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
 * The release rule is read from Trust & Risk only for a payout whose other inputs already hold, and
 * first without a decision record: only a payout that rule would hold is asked about for the record.
 * So a payout that waits, on its work, a claim, the review period or the sign-off, leaves none.
 * Batches walk the payouts by
 * id from where the last run of this process stopped, so payouts that stay not eligible never keep
 * later ones from being looked at. No amount, reference or id is logged; the summary holds counts.
 *
 * **An evaluation that keeps failing reaches a person** (FIX-COM-004, box "Ops escalation";
 * `docs/implementation/FIX-COM-004-evaluation-alert-plan.md`). A look fails when it throws, or when
 * the only thing missing is an answer of Trust & Risk. After `alertAfterFailures` counted failures in
 * a row, one open `SWEEP_ADVANCE_FAILED` item names the payout. The payout is still tried on every
 * walk; a later good look neither closes the item nor hides it, and the item moves no money.
 */
export const EVALUATE_PAYOUTS_SETTINGS = Object.freeze({
  /** Payouts per run (engineering constant). */
  batch: 100,
  /** Counted failures in a row before a person gets it, and the time between two counted ones. */
  ...CHECK_ALERT_SETTINGS,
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
  /**
   * This run ended a walk over all waiting payouts in which every failure that had to reach a person
   * did. A run looks at one page, so a good page alone does not show that the check works.
   */
  readonly walkedClean: boolean;
}

const OPERATION = 'EvaluatePayoutEligibility';
const ACTOR = RECONCILE_PAYMENTS_ACTOR;
const RULE_ONLY = 'RELEASE_RULE_UNCONFIGURED';
const ALERT_KIND: ReconciliationKind = 'SWEEP_ADVANCE_FAILED';
/** The reasons that mean "no answer came", not "the answer is no". */
const UNANSWERED: ReadonlySet<string> = new Set([
  'CLAIM_STATUS_UNKNOWN',
  'RISK_HOLD_UNKNOWN',
  'PAYEE_STATUS_UNKNOWN',
]);
/** The reasons the company's account alone gives (G-COM-002-7); the release rule is still looked at. */
const OF_PAYEE: ReadonlySet<string> = new Set(['PAYEE_STATUS_UNKNOWN', 'PAYEE_NOT_ACTIVE']);
/** Who asks Trust & Risk for the rule: the job's system actor. */
const POLICY_ACTOR = Object.freeze({ type: 'system' as const, id: ACTOR.id });

type Evaluated =
  | { readonly kind: 'HELD' }
  | { readonly kind: 'GONE' }
  | { readonly kind: 'NOT_ELIGIBLE'; readonly reasons: readonly string[] };

/** Nothing is missing but an answer of Trust & Risk or of the provider. */
const isUnanswered = (evaluated: Evaluated): boolean =>
  evaluated.kind === 'NOT_ELIGIBLE' && evaluated.reasons.every((reason) => UNANSWERED.has(reason));

/** Only the company's account stands in the way, for this reason. */
const stoppedOnlyBy = (evaluated: Evaluated, reason: string): boolean =>
  evaluated.kind === 'NOT_ELIGIBLE' &&
  evaluated.reasons.length === 1 &&
  evaluated.reasons[0] === reason;

/** What a payout still lacks, looked at without a decision record; empty when it is about to be held. */
async function missingFor(
  runtime: PayoutRuntime,
  payout: Payout,
  facts: PayoutEligibilityFacts,
  now: Date,
): Promise<readonly string[]> {
  // without the rule first: only a payout whose other inputs hold asks Trust & Risk for it
  const others = evaluatePayoutEligibility(payout, facts, null, now).reasons.filter(
    (reason) => reason !== RULE_ONLY,
  );
  if (others.some((reason) => !OF_PAYEE.has(reason))) {
    return others;
  }
  // then the rule without a decision record: a payout it would not hold yet leaves none, however
  // often it is looked at, and a new rule version counts on the next run (G-COM-004-11)
  const standing = await standingReleaseRuleOf(runtime, payout);
  if (standing !== undefined) {
    const expected = evaluatePayoutEligibility(payout, facts, standing, now);
    if (!expected.eligible) return expected.reasons;
  }
  return others;
}

async function whatIsMissing(
  runtime: PayoutRuntime,
  tx: Transaction,
  payoutId: string,
  now: Date,
): Promise<readonly string[]> {
  const payout = await runtime.payoutRecords.loadPayout(tx, payoutId);
  if (payout?.state !== 'NOT_ELIGIBLE') return [];
  return missingFor(runtime, payout, await eligibilityFactsOf(runtime, tx, payout), now);
}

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
  const missing = await missingFor(runtime, payout, facts, now);
  if (missing.length > 0) return { kind: 'NOT_ELIGIBLE', reasons: missing };
  // the recorded decision, asked only for a payout that is about to be held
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

/** One look at a payout, in its own transaction. */
function lookAt(runtime: PayoutRuntime, candidate: Payout, now: Date): Promise<Evaluated> {
  return requireDatabase(runtime).transaction(async (tx) => {
    const found = await evaluateOne(runtime, tx, candidate.id, now);
    // G-COM-002-7: everything else holds, so a person is told of the company, once
    if (stoppedOnlyBy(found, 'PAYEE_NOT_ACTIVE')) {
      await tellOfPayee(runtime, tx, candidate, OPERATION, ACTOR);
    }
    return found;
  });
}

/** Whose failures in a row are counted. */
const subject = (payoutId: string) => ({ check: 'PAYOUT_ELIGIBILITY', payoutId }) as const;

/**
 * One open item per payout, under the payment's lock (two replicas may both have counted enough). A
 * payout evaluated meanwhile needs none. Once a person closed the item, the next failure opens one
 * again: the payout still waits and nothing else shows it.
 */
async function handToPerson(
  runtime: PayoutRuntime,
  tx: Transaction,
  candidate: Payout,
  now: Date,
): Promise<string> {
  await runtime.payments.lockPayment(tx, candidate.paymentId);
  const payout = await runtime.payoutRecords.loadPayout(tx, candidate.id);
  if (payout?.state !== 'NOT_ELIGIBLE') return 'evaluation_already_evaluated';
  const items = await runtime.reconciliation.listReconciliationItemsForPayment(
    tx,
    payout.paymentId,
  );
  const shown = items.some(
    (item) => item.kind === ALERT_KIND && item.payoutId === payout.id && item.status === 'OPEN',
  );
  if (shown) return 'evaluation_already_with_person';
  const item = await runtime.reconciliation.createReconciliationItem(tx, {
    id: runtime.newId(),
    kind: ALERT_KIND,
    paymentId: payout.paymentId,
    payoutId: payout.id,
    // nothing is compared: the evaluation gave no answer
    difference: money(0n, payout.amount.currency),
    detectedAt: now,
  });
  await handOver(runtime, tx, OPERATION, [], ACTOR, [
    { kind: 'RECONCILIATION_ITEM_OPENED', reconciliationItemId: item.id },
  ]);
  return 'evaluation_item_opened';
}

/**
 * The job of one process. It keeps where its last batch stopped (an id, in memory only): a restart
 * or another replica starts from the first payout again, which costs a repeated evaluation and
 * changes nothing (each move is saved onto the version it was computed from). The failures in a row
 * are in the database (G-COM-002-31), so a worker that restarts often still reaches the limit.
 */
export function createEvaluatePayoutsSweep(
  runtime: PayoutRuntime & { readonly checkFailures: CheckFailureRepository },
): (run?: PayoutEvaluationRun) => Promise<PayoutEvaluationSummary> {
  let afterId: string | undefined;
  /** A payout of this walk could not be handed to a person. */
  let untoldInWalk = false;

  async function sweep(run: PayoutEvaluationRun): Promise<PayoutEvaluationSummary> {
    const outcomes: Record<string, number> = {};
    const count = (key: string): void => {
      outcomes[key] = (outcomes[key] ?? 0) + 1;
    };
    const summary = (
      examined: number,
      interrupted: boolean,
      walkedClean = false,
    ): PayoutEvaluationSummary =>
      Object.freeze({ examined, outcomes: Object.freeze(outcomes), interrupted, walkedClean });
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
    const failedLook = async (candidate: Payout, errorCode: string): Promise<void> => {
      try {
        // committed on its own: when the item below cannot be written, the count stays
        const { failures } = await database.transaction((tx) =>
          runtime.checkFailures.countFailure(tx, subject(candidate.id), {
            errorCode,
            failedAt: now,
            spacingMs: EVALUATE_PAYOUTS_SETTINGS.failureSpacingMs,
          }),
        );
        if (failures < EVALUATE_PAYOUTS_SETTINGS.alertAfterFailures) return;
        count(await database.transaction((tx) => handToPerson(runtime, tx, candidate, now)));
      } catch (error) {
        // the next look tries again; a run with this count tells nobody of the payout, so it counts
        // as a failed run of the check itself (`noteCheck`)
        codes.add(isAppError(error) ? error.code : 'INTERNAL');
        count('evaluation_handoff_failed');
        untoldInWalk = true;
      }
    };
    /**
     * A look that got its answer sets the failures in a row back to none, after the evaluation is
     * committed and on its own: a count that cannot be written never holds a payout back.
     */
    const answeredLook = async (payoutId: string): Promise<void> => {
      try {
        await database.transaction((tx) =>
          runtime.checkFailures.clearFailures(tx, subject(payoutId)),
        );
      } catch (error) {
        // the old count stays until the next good look, so at worst a person hears too early
        codes.add(isAppError(error) ? error.code : 'INTERNAL');
        count('evaluation_count_not_cleared');
      }
    };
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
        const evaluated = await lookAt(runtime, candidate, now);
        if (!isUnanswered(evaluated)) await answeredLook(candidate.id);
        if (evaluated.kind === 'HELD') count('evaluation_held');
        else if (evaluated.kind === 'GONE') count('evaluation_already_evaluated');
        else {
          count('evaluation_not_eligible');
          for (const reason of evaluated.reasons)
            count(`evaluation_reason_${reason.toLowerCase()}`);
          if (isUnanswered(evaluated)) {
            count('evaluation_unanswered');
            await failedLook(candidate, evaluated.reasons[0] ?? 'INTERNAL');
          }
          if (evaluated.reasons.includes('DISPUTE_RECORDED')) {
            // set up after the check that holds it back: nobody was told of it then
            await database.transaction(async (tx) => {
              const payment = await runtime.payments.lockPayment(tx, candidate.paymentId);
              if (payment !== undefined) {
                await tellOfHeldPayouts(runtime, tx, payment, OPERATION, ACTOR);
              }
            });
          }
        }
      } catch (error) {
        // a payout another writer moved meanwhile is looked at again on a later run
        if (isWriteConflict(error)) {
          count('evaluation_conflict');
          continue;
        }
        const code = isAppError(error) ? error.code : 'INTERNAL';
        codes.add(code);
        count('evaluation_failed');
        await failedLook(candidate, code);
      }
    }
    // the end was reached: the next run starts from the first payout again
    let walkedClean = false;
    if (!interrupted && candidates.length < limit) {
      walkedClean = !untoldInWalk;
      afterId = undefined;
      untoldInWalk = false;
    }
    if (codes.size > 0) {
      try {
        runtime.logger.warn('commerce evaluate-payouts: payouts or their counts were not written', {
          operation: 'EvaluatePayouts',
          failed: outcomes.evaluation_failed ?? 0,
          counts_not_cleared: outcomes.evaluation_count_not_cleared ?? 0,
          error_codes: [...codes].sort().join(','),
        });
      } catch {
        // telemetry never fails the work it observes
      }
    }
    return summary(examined, interrupted, walkedClean);
  }

  return (run: PayoutEvaluationRun = {}) =>
    getContext() !== undefined
      ? sweep(run)
      : runWithContext({ correlation_id: runtime.newId() }, () => sweep(run));
}

/** What a run of `createReadPayeeStatusesJob` did: counts only, never an id. */
export interface PayeeStatusesSummary {
  readonly examined: number;
  readonly outcomes: Readonly<Record<string, number>>;
  readonly interrupted: boolean;
}

/**
 * G-COM-002-7: asks the provider about the companies whose waiting payouts lack nothing but a recent answer
 * about their account. The evaluation job may not call a provider, so this runs beside the provider sweep
 * (ADR-0019 PC-11). Each company is asked once per run.
 *
 * A payout whose company has a recent answer is evaluated here at once, as `EvaluatePayouts` does it, in a
 * transaction of its own after the question. Both jobs walk the payouts page by page, each at its own place,
 * so with several pages an answer would have run out before the other job came to its payout. It releases
 * nothing. Without an answer the evaluation's own count of failures tells a person.
 */
export function createReadPayeeStatusesJob(
  runtime: PayoutRuntime & { readonly checkFailures: CheckFailureRepository },
): (run?: PayoutEvaluationRun) => Promise<PayeeStatusesSummary> {
  let afterId: string | undefined;

  async function read(run: PayoutEvaluationRun): Promise<PayeeStatusesSummary> {
    const outcomes: Record<string, number> = {};
    const count = (key: string): void => {
      outcomes[key] = (outcomes[key] ?? 0) + 1;
    };
    const answer = (examined: number, interrupted: boolean): PayeeStatusesSummary =>
      Object.freeze({ examined, outcomes: Object.freeze(outcomes), interrupted });
    if (runtime.providers === undefined) return answer(0, false);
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
    const asked = new Set<string>();
    let examined = 0;
    for (const candidate of candidates) {
      if (run.shouldStop?.() === true) return answer(examined, true);
      examined += 1;
      afterId = candidate.id;
      const company = `${candidate.provider}:${candidate.payeeOrganizationId}`;
      try {
        const reasons = await database.transaction((tx) =>
          whatIsMissing(runtime, tx, candidate.id, now),
        );
        if (reasons.some((reason) => !OF_PAYEE.has(reason))) continue;
        if (reasons.includes('PAYEE_STATUS_UNKNOWN')) {
          if (asked.has(company)) continue;
          asked.add(company);
          const said = await askPayeeStatus(runtime, candidate);
          count(`payee_status_${said.toLowerCase()}`);
          if (said === 'UNANSWERED') continue;
        }
        const evaluated = await lookAt(runtime, candidate, now);
        if (evaluated.kind === 'HELD') count('evaluation_held');
        if (!isUnanswered(evaluated)) {
          await database.transaction((tx) =>
            runtime.checkFailures.clearFailures(tx, subject(candidate.id)),
          );
        }
      } catch (error) {
        // another writer moved it meanwhile; what is left is looked at again
        if (isWriteConflict(error)) {
          count('evaluation_conflict');
          continue;
        }
        // the evaluation looks at the same payout itself, counts its failure and tells a person
        count('payee_status_failed');
      }
    }
    if (candidates.length < limit) afterId = undefined;
    return answer(examined, false);
  }

  return (run: PayoutEvaluationRun = {}) =>
    getContext() !== undefined
      ? read(run)
      : runWithContext({ correlation_id: runtime.newId() }, () => read(run));
}
