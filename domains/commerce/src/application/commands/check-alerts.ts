import type { Transaction } from '@fixora/platform-database';
import { isAppError } from '@fixora/platform-errors';

import type { CheckFailureRepository, CountedCheck } from '../../domain/aggregates/model.js';
import { RECONCILE_PROVIDER_FACTS_SETTINGS } from './provider-sweep.js';
import { type CommerceRuntime, requireDatabase } from './runtime.js';

/**
 * G-COM-002-31: a scheduled check of payments and payouts that keeps failing as a whole, or that keeps
 * finding work it can neither do nor hand to a person, tells staff once. Before this it was a line in a
 * log. A fault that already gives a person an item (one request, one report, one payout) is not counted
 * here: that person knows.
 *
 * It only counts and tells. It sends nothing, asks the provider nothing and changes no payment, payout
 * or request.
 *
 * - `alertAfterFailures` counted failures in a row, `failureSpacingMs` apart, open the one record of the
 *   check through the composed port; each later counted failure refreshes that same record.
 * - A run that names what fails (`recordIds`: the companies whose payouts are not compared) opens one record for
 *   each instead, so that a second one shows, and closes those of what it no longer names (G-COM-005-55).
 *   A run that threw knows nothing of them: it opens the one record of the check and closes none.
 * - The first run that works sets the count back to none and closes the record, in one transaction.
 * - The count is in the database, so a restart loses nothing and replicas share it.
 */
export const CHECK_ALERT_SETTINGS = Object.freeze({
  /** As one dispute the provider sweep keeps failing on (`disputeAttempts`); no value of its own. */
  alertAfterFailures: RECONCILE_PROVIDER_FACTS_SETTINGS.disputeAttempts,
  failureSpacingMs: RECONCILE_PROVIDER_FACTS_SETTINGS.disputeAttemptSpacingMs,
});

/** The checks that are told about as a whole; one payout's check has its own item. */
export type AlertedCheck = Exclude<CountedCheck, 'PAYOUT_ELIGIBILITY'>;

/** Where staff see it: the composition root binds the list of failed jobs. Both in the caller's transaction. */
export interface CheckAlertPort {
  open(
    tx: Transaction,
    alert: {
      readonly check: AlertedCheck;
      readonly errorCode: string;
      readonly failures: number;
      readonly failedAt: Date;
      /**
       * One record for each of these, and every other one of the check is closed. Absent: the one record of the
       * check, and no other one is touched, because the run says nothing about them.
       */
      readonly recordIds?: readonly string[];
      /** More fail than `recordIds` names: the one record of the check says so with this code. */
      readonly moreCode?: string;
    },
  ): Promise<void>;
  close(tx: Transaction, check: AlertedCheck): Promise<void>;
}

export interface CheckAlertRuntime extends CommerceRuntime {
  readonly checkFailures: CheckFailureRepository;
  readonly checkAlerts: CheckAlertPort | undefined;
}

/**
 * How far a run came.
 *
 * - `COMPLETE`: it did all there was to do.
 * - `OUT_OF_TIME`: its own time bound ended it. Once says little; every time means that the rest of
 *   its work is never reached.
 * - `INCONCLUSIVE`: the worker was stopped, or the run looked at a part only.
 */
export type CheckRunEnd = 'COMPLETE' | 'OUT_OF_TIME' | 'INCONCLUSIVE';

/** How a run ended: its counts, or what it threw. */
export type CheckRun =
  | {
      readonly outcomes: Readonly<Record<string, number>>;
      readonly ended: CheckRunEnd;
      /** What fails, each told apart from the others by a record of its own (G-COM-005-55); never a name. */
      readonly recordIds?: readonly string[];
      /** More fail than `recordIds` names. */
      readonly more?: boolean;
    }
  | { readonly error: unknown };

type Verdict =
  | { readonly kind: 'WORKED' }
  | { readonly kind: 'UNDECIDED' }
  | { readonly kind: 'FAILED'; readonly code: string };

/** Something could not be done and nobody was told. */
const STEP_FAILED = 'CHECK_STEP_FAILED';
/** The run was ended by its own time bound. */
const OUT_OF_TIME = 'CHECK_OUT_OF_TIME';
/** The provider answered none of the questions of the run. */
const NOT_ANSWERING = 'PROVIDER_NOT_ANSWERING';
/** The provider refused every question of the run: a wrong key, or one payment it refuses. */
const REFUSED = 'PROVIDER_REFUSED';

/** The payouts of a company were not compared with the provider's list for days (FIX-COM-005 box 4). */
const NOT_COMPARED = 'PAYOUTS_NOT_COMPARED';
/** Of still more companies than have a record of their own. */
const MORE_NOT_COMPARED = 'MORE_PAYOUTS_NOT_COMPARED';

/** A card hold that stands was not seen at the provider for days (G-COM-006-1). */
const NOT_SHOWN = 'CARD_HOLDS_NOT_SHOWN';

/** Failures of a run that gave nobody an item, by the count keys of the sweeps. */
function untold(check: AlertedCheck, of: (key: string) => number): number {
  if (check === 'PROVIDER_REPORTS') return of('fact_handoff_failed') + of('handoff_failed');
  return (
    // a request that failed gets an item; one more failure than items is one nobody knows of
    Math.max(0, of('failed') - of('item_sweep_advance_failed')) +
    Math.max(0, of('payout_failed') - of('payout_item_sweep_advance_failed')) +
    // the answers of the money calls: an hour later one that still fails has its item
    of('answer_failed') +
    of('evaluation_handoff_failed') +
    // pay that waits for a rule, and nobody was told of it
    of('undecided_pay_failed')
  );
}

export function verdictOf(check: AlertedCheck, run: CheckRun): Verdict {
  if ('error' in run) {
    // a run that threw says nothing about the provider: its other check covers it
    if (check === 'PROVIDER_ANSWERS') return { kind: 'UNDECIDED' };
    return { kind: 'FAILED', code: isAppError(run.error) ? run.error.code : 'INTERNAL' };
  }
  const of = (key: string): number => run.outcomes[key] ?? 0;
  if (check === 'PROVIDER_ANSWERS') {
    // `handed_unreadable` is left out: it also follows a read that failed
    const answered = [
      'read_resolved',
      'read_unresolved',
      'created',
      'not_readable_yet',
      'handed_amount_differs',
      'handed_share_not_above_fee',
    ].reduce((sum, key) => sum + of(key), 0);
    if (answered > 0) return { kind: 'WORKED' };
    if (of('read_read_failed') + of('fee_read_failed') > 0) {
      return { kind: 'FAILED', code: NOT_ANSWERING };
    }
    if (of('read_read_refused') + of('fee_read_refused') > 0) {
      return { kind: 'FAILED', code: REFUSED };
    }
    // nothing was asked, or only a capture was refused that a person already has
    // (`fee_read_refused_with_person`): that says nothing
    return { kind: 'UNDECIDED' };
  }
  if (check === 'PAYOUT_LISTS') {
    if (of('payouts_not_compared') > 0) return { kind: 'FAILED', code: NOT_COMPARED };
    return { kind: run.ended === 'COMPLETE' ? 'WORKED' : 'UNDECIDED' };
  }
  if (check === 'CARD_HOLDS') {
    if (of('holds_not_shown') > 0) return { kind: 'FAILED', code: NOT_SHOWN };
    return { kind: run.ended === 'COMPLETE' ? 'WORKED' : 'UNDECIDED' };
  }
  if (untold(check, of) > 0) return { kind: 'FAILED', code: STEP_FAILED };
  if (run.ended === 'OUT_OF_TIME') return { kind: 'FAILED', code: OUT_OF_TIME };
  // a run that was stopped, or saw a part only, did not show that everything works
  return { kind: run.ended === 'COMPLETE' ? 'WORKED' : 'UNDECIDED' };
}

export type NotedCheck = 'WORKED' | 'UNDECIDED' | 'COUNTED' | 'TOO_SOON' | 'TOLD' | 'CLOSED';

/** Notes how one run of a check ended. Rejects when it cannot be written; the next run notes again. */
export async function noteCheck(
  runtime: CheckAlertRuntime,
  check: AlertedCheck,
  run: CheckRun,
): Promise<NotedCheck> {
  const alerts = runtime.checkAlerts;
  const verdict = verdictOf(check, run);
  if (alerts === undefined || verdict.kind === 'UNDECIDED') return 'UNDECIDED';
  const failedAt = runtime.clock();
  return requireDatabase(runtime).transaction(async (tx) => {
    if (verdict.kind === 'WORKED') {
      const before = await runtime.checkFailures.clearFailures(tx, { check });
      if (before < CHECK_ALERT_SETTINGS.alertAfterFailures) return 'WORKED';
      await alerts.close(tx, check);
      return 'CLOSED';
    }
    const { failures, counted } = await runtime.checkFailures.countFailure(
      tx,
      { check },
      { errorCode: verdict.code, failedAt, spacingMs: CHECK_ALERT_SETTINGS.failureSpacingMs },
    );
    if (!counted) return 'TOO_SOON';
    if (failures < CHECK_ALERT_SETTINGS.alertAfterFailures) return 'COUNTED';
    const { recordIds = [], more = false } = 'error' in run ? {} : run;
    await alerts.open(tx, {
      check,
      errorCode: verdict.code,
      failures,
      failedAt,
      ...(recordIds.length === 0 ? {} : { recordIds }),
      ...(more ? { moreCode: MORE_NOT_COMPARED } : {}),
    });
    return 'TOLD';
  });
}
