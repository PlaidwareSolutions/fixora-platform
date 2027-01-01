import { money } from '@fixora/money';
import type { Transaction } from '@fixora/platform-database';
import { isAppError } from '@fixora/platform-errors';
import { getContext, runWithContext } from '@fixora/platform-observability';

import {
  PAYMENT_STATES_CHARGED,
  type PaymentState,
} from '../../domain/value-objects/vocabulary.js';
import { listMoneyItems } from './customer-items.js';
import { RELEASE_HOLD_ACTOR } from './actors.js';
import { type ReconciliationKind, advancePaymentIntent } from './advance.js';
import { chargeJobOf } from './false-charge.js';
import { isChargeWithoutWork, completionStanding, tellOfChargedJob } from './ended-job-charge.js';
import { type JobEnd, RELEASE_COMMAND, askForRelease, jobEndOf } from './hold-release.js';
import type { PayoutRuntime } from './payout-commands.js';
import { type CommerceRuntime, handOver, requireDatabase } from './runtime.js';

/**
 * G-COM-004-1 step 3 (ADR-0023; test money only): the regular check that frees the hold of every job
 * that ended before a charge. It needs no news: whatever a consumer missed, a late hold or a job taken
 * back without a cancelled work order, the next run finds. Each run does four things:
 *
 * 1. sends each release that was asked for and never sent, and applies an answer nobody applied. One the
 *    provider did not take is not sent again here: that is a person's READ;
 * 2. looks at the payments that still hold money, asks what became of each job, and asks for and sends
 *    the release of those that ended. The database allows one release for each payment, so this, the
 *    consumer and a second worker never release twice;
 * 3. looks at the charges that two people took into the record (G-COM-005-16), and corrects what each is for
 *    when its job ended or was completed after that. What the homeowner and the company are shown follows;
 * 4. looks at the ordinary charges of jobs whose completion Commerce has not heard of, and tells a person of
 *    each whose job ended, during the charge or after it (G-COM-002-27), and of each whose work reads completed
 *    for days while that news never reached Commerce. Nothing is paid or given back.
 *
 * A run is bounded and goes on where the last one of this process stopped, so rows that stay as they are
 * never keep later ones from being looked at. A job that ended whose hold cannot be freed reaches a person
 * once. A job taken back only moments ago, or one that cannot be read, is left for the next run; when reading
 * keeps failing a person is told, and told again while it lasts once they closed that alert.
 */
export const RELEASE_HOLDS_SETTINGS = Object.freeze({
  /** One run's own bound; checked between payments. */
  runBoundMs: 60 * 1000,
  /** Requests, and then payments, per run. */
  batch: 100,
  /** How long the latest charge, hold or raise may still settle by itself before a person is told. */
  marginMs: 10 * 60 * 1000,
  /** Counted failures in a row before a person is told, and the time between two that count. */
  alertAfterFailures: 5,
  failureSpacingMs: 30 * 60 * 1000,
});

export interface ReleaseHoldsRun {
  readonly now?: Date;
  /** Stops between payments (the runner's signal and bound). */
  readonly shouldStop?: () => boolean;
  readonly batch?: number;
}

export interface ReleaseHoldsSummary {
  readonly examined: number;
  /** Counts only; never an id. */
  readonly outcomes: Readonly<Record<string, number>>;
  readonly interrupted: boolean;
  /** False: no provider is composed, so nothing was read or sent. */
  readonly providerComposed: boolean;
}

const ACTOR = RELEASE_HOLD_ACTOR;
const NOT_RELEASED: ReconciliationKind = 'HOLD_NOT_RELEASED';
const HELD: readonly PaymentState[] = ['AUTHORIZED', 'CAPTURE_PENDING'];
const CANNOT_CHECK: ReconciliationKind = 'SWEEP_ADVANCE_FAILED';

/**
 * Tells a person, under the payment's lock. A hold that stays is told once for each payment: its item cannot
 * be closed until the case is decided. When work may be owed (`owed`) it is told beside any other open item,
 * because another one says nothing about the work and may be closed. Everything else is told only while no
 * other item is open, because a person then looks at the payment already. A job that cannot be read is told
 * again after its item was closed, because nothing else would say that it still lasts. False when nothing was
 * written.
 */
async function tellOnce(
  runtime: CommerceRuntime,
  tx: Transaction,
  paymentId: string,
  kind: ReconciliationKind,
  owed: boolean,
  states: readonly PaymentState[],
): Promise<boolean> {
  const payment = await runtime.payments.lockPayment(tx, paymentId);
  if (payment === undefined || !states.includes(payment.state)) return false;
  const items = await listMoneyItems(runtime, tx, paymentId);
  if (!owed && items.some((item) => item.status === 'OPEN')) return false;
  if (kind === NOT_RELEASED && items.some((item) => item.kind === kind)) return false;
  const item = await runtime.reconciliation.createReconciliationItem(tx, {
    id: runtime.newId(),
    kind,
    paymentId,
    // nothing is compared
    difference: money(0n, payment.currency),
    detectedAt: runtime.clock(),
  });
  await handOver(runtime, tx, RELEASE_COMMAND, [], ACTOR, [
    { kind: 'RECONCILIATION_ITEM_OPENED', reconciliationItemId: item.id },
  ]);
  return true;
}

/** Corrects what a recorded charge is for, under the payment's lock, and records when and by what. */
async function correct(
  runtime: CommerceRuntime,
  tx: Transaction,
  paymentId: string,
  job: 'ENDED' | 'APPROVED_PRICE',
  end: JobEnd,
): Promise<boolean> {
  const payment = await runtime.payments.lockPayment(tx, paymentId);
  if (payment === undefined) return false;
  const before = await runtime.keptHolds.recordedChargeJob(tx, paymentId);
  if (!(await runtime.keptHolds.correctChargeJob(tx, paymentId, job))) return false;
  await runtime.audit(tx, {
    actor: { type: ACTOR.type, id: ACTOR.id },
    action: 'payment.recorded-charge.correct',
    resource: { type: 'payment', id: paymentId },
    before: { charge_is_for: before },
    // the reason: what the job turned out to be
    after: { charge_is_for: job, job: end, corrected_at: runtime.clock().toISOString() },
  });
  return true;
}

/** The failures in a row of one payment, as this process counted them. */
interface Failures {
  readonly count: number;
  readonly countedAt: number;
}

/**
 * The job of one process: where the last run stopped and the failures in a row are kept in memory, as
 * `createEvaluatePayoutsSweep` keeps them. A restart starts from the oldest again and counts from none.
 */
export function createReleaseHoldsSweep(
  runtime: PayoutRuntime,
): (run?: ReleaseHoldsRun) => Promise<ReleaseHoldsSummary> {
  let afterRequest: string | undefined;
  let afterPayment: string | undefined;
  let afterCharge: string | undefined;
  let afterUnfinished: string | undefined;
  const failures = new Map<string, Failures>();
  /** Charges of completed work of an open visit that the last look found without the completion. */
  const undated = new Set<string>();

  function keepsFailing(paymentId: string, now: Date): boolean {
    const { alertAfterFailures, failureSpacingMs } = RELEASE_HOLDS_SETTINGS;
    const at = now.getTime();
    let known = failures.get(paymentId);
    if (known === undefined || at - known.countedAt >= failureSpacingMs) {
      known = { count: (known?.count ?? 0) + 1, countedAt: at };
      failures.set(paymentId, known);
    }
    return known.count >= alertAfterFailures;
  }

  async function sweep(provider: string, run: ReleaseHoldsRun): Promise<ReleaseHoldsSummary> {
    const outcomes: Record<string, number> = {};
    const count = (key: string): void => {
      outcomes[key] = (outcomes[key] ?? 0) + 1;
    };
    const codes = new Set<string>();
    const failed = (key: string, error: unknown): void => {
      count(key);
      codes.add(isAppError(error) ? error.code : 'INTERNAL');
    };
    let examined = 0;
    const progress = { interrupted: false };
    const stop = (): boolean => {
      if (run.shouldStop?.() === true) progress.interrupted = true;
      return progress.interrupted;
    };
    const database = requireDatabase(runtime);
    const now = run.now ?? runtime.clock();
    const limit = run.batch ?? RELEASE_HOLDS_SETTINGS.batch;

    const send = async (operationId: string): Promise<void> => {
      try {
        const outcome = await advancePaymentIntent(runtime, operationId, {
          noResend: true,
          actor: ACTOR,
        });
        count(`release_${outcome.kind.toLowerCase()}`);
      } catch (error) {
        failed('release_failed', error);
      }
    };
    const tell = async (
      paymentId: string,
      kind: ReconciliationKind,
      { owed = false, states = HELD } = {},
    ): Promise<void> => {
      if (
        await database.transaction((tx) => tellOnce(runtime, tx, paymentId, kind, owed, states))
      ) {
        count(`item_${kind.toLowerCase()}`);
      }
    };
    /** The job of this payment could not be checked: told once that has failed long enough. */
    const checkFailed = async (paymentId: string, states = HELD): Promise<void> => {
      if (!keepsFailing(paymentId, now)) return;
      try {
        await tell(paymentId, CANNOT_CHECK, { states });
        // counted from none again: a closed alert comes back only when it goes on failing as long
        failures.delete(paymentId);
      } catch (toldError) {
        // the count stays, so the next look tries to tell again
        failed('handoff_failed', toldError);
      }
    };

    // 1. the releases asked for: by the consumer, or by a run that stopped before the send
    const asked = await database.transaction((tx) =>
      runtime.intents.listOpenReleases(tx, {
        provider,
        limit,
        ...(afterRequest === undefined ? {} : { afterOperationId: afterRequest }),
      }),
    );
    for (const operationId of asked) {
      if (stop()) break;
      examined += 1;
      afterRequest = operationId;
      await send(operationId);
    }
    if (!progress.interrupted && asked.length < limit) afterRequest = undefined;

    // 2. the payments that still hold money
    const held = progress.interrupted
      ? []
      : await database.transaction((tx) =>
          runtime.payments.listHeldPayments(tx, {
            provider,
            limit,
            ...(afterPayment === undefined ? {} : { afterPaymentId: afterPayment }),
          }),
        );
    for (const payment of held) {
      if (stop()) break;
      examined += 1;
      afterPayment = payment.id;
      try {
        const end = await jobEndOf(runtime, payment.workOrderId);
        count(`job_${end.toLowerCase()}`);
        if (end === 'ENDED') {
          const { release, lastAskedAt } = await database.transaction(async (tx) => ({
            release: await askForRelease(runtime, tx, payment.id, ACTOR),
            lastAskedAt: Math.max(
              payment.stateChangedAt.getTime(),
              ...(await runtime.intents.listIntentsForPayment(tx, payment.id)).map((intent) =>
                intent.askedAt.getTime(),
              ),
            ),
          }));
          if (release.kind === 'ASKED') await send(release.operationId);
          else {
            count(`ask_${release.kind.toLowerCase()}`);
            // a request on its way settles by itself, or the sweep of open requests tells a person
            const settled = now.getTime() - lastAskedAt >= RELEASE_HOLDS_SETTINGS.marginMs;
            if (release.kind !== 'NOT_HELD' && settled) await tell(payment.id, NOT_RELEASED);
          }
        } else if (end !== 'RUNNING' && end !== 'JUST_TAKEN_BACK') {
          await tell(payment.id, NOT_RELEASED, { owed: end !== 'UNKNOWN' });
        }
        failures.delete(payment.id);
      } catch (error) {
        failed('check_failed', error);
        await checkFailed(payment.id);
      }
    }
    // the end was reached: the next run starts from the oldest again
    if (!progress.interrupted && held.length < limit) afterPayment = undefined;

    // 3. what each recorded charge is for
    const charges = progress.interrupted
      ? []
      : await database.transaction((tx) =>
          runtime.keptHolds.listRecordedCharges(tx, {
            provider,
            limit,
            ...(afterCharge === undefined ? {} : { afterPaymentId: afterCharge }),
          }),
        );
    for (const { paymentId, workOrderId } of charges) {
      if (stop()) break;
      examined += 1;
      afterCharge = paymentId;
      try {
        const end = await jobEndOf(runtime, workOrderId);
        // a job taken back only moments ago may still turn out as completed: the next run looks again
        const job = end === 'JUST_TAKEN_BACK' ? undefined : chargeJobOf(end);
        if (job === undefined) count('charge_not_known');
        else if (await database.transaction((tx) => correct(runtime, tx, paymentId, job, end))) {
          count('charge_corrected');
        }
      } catch (error) {
        failed('charge_check_failed', error);
      }
    }
    if (!progress.interrupted && charges.length < limit) afterCharge = undefined;

    // 4. the ordinary charges of jobs that may have ended before their work was completed
    const unfinished = progress.interrupted
      ? []
      : await database.transaction((tx) =>
          runtime.payments.listChargesWithoutCompletion(tx, {
            provider,
            limit,
            ...(afterUnfinished === undefined ? {} : { afterPaymentId: afterUnfinished }),
          }),
        );
    for (const payment of unfinished) {
      if (stop()) break;
      examined += 1;
      afterUnfinished = payment.id;
      try {
        // the other domains are asked only where the money is undecided
        if (await database.transaction((tx) => isChargeWithoutWork(runtime, tx, payment))) {
          const end = await jobEndOf(runtime, payment.workOrderId);
          count(`charged_job_${end.toLowerCase()}`);
          const ended = end === 'ENDED' || end === 'WORK_MAY_HAVE_STARTED' || end === 'UNKNOWN';
          // completed: that news is on its way to Commerce, unless it takes too long
          const news = ended ? 'NO' : await completionStanding(runtime, payment, end, now);
          // without a date the next run has to see the same: the news takes seconds
          const overdue = news === 'OVERDUE' || (news === 'UNDATED' && undated.has(payment.id));
          if (news === 'UNDATED' && !overdue) undated.add(payment.id);
          else undated.delete(payment.id);
          if (overdue) count('charged_job_completion_overdue');
          const tellNow = (tx: Transaction) =>
            tellOfChargedJob(runtime, tx, payment.id, RELEASE_COMMAND, ACTOR);
          if ((ended || overdue) && (await database.transaction(tellNow)))
            count('item_charged_job_ended');
        }
        failures.delete(payment.id);
      } catch (error) {
        failed('charged_check_failed', error);
        await checkFailed(payment.id, PAYMENT_STATES_CHARGED);
      }
    }
    if (!progress.interrupted && unfinished.length < limit) afterUnfinished = undefined;
    if (codes.size > 0) {
      try {
        // counts and stable codes only, never an id
        runtime.logger.warn('commerce release-holds: holds were not checked', {
          operation: RELEASE_COMMAND,
          failed:
            (outcomes.check_failed ?? 0) +
            (outcomes.release_failed ?? 0) +
            (outcomes.charge_check_failed ?? 0) +
            (outcomes.charged_check_failed ?? 0),
          error_codes: [...codes].sort().join(','),
        });
      } catch {
        // telemetry never fails the work it observes
      }
    }
    return Object.freeze({
      examined,
      outcomes: Object.freeze(outcomes),
      interrupted: progress.interrupted,
      providerComposed: true,
    });
  }

  return (run: ReleaseHoldsRun = {}) => {
    // only its own payments: a call goes to the provider that holds the money
    const provider = runtime.providers?.provider;
    if (provider === undefined) {
      return Promise.resolve(
        Object.freeze({
          examined: 0,
          outcomes: Object.freeze({}),
          interrupted: false,
          providerComposed: false,
        }),
      );
    }
    return getContext() !== undefined
      ? sweep(provider, run)
      : runWithContext({ correlation_id: runtime.newId() }, () => sweep(provider, run));
  };
}
